package com.k2fsa.sherpa.onnx

import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString.Companion.encodeUtf8
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Assume.assumeTrue
import java.io.File
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class GeminiLiveClientTest {

    @Test
    fun setupJsonCarriesLanguageHintsAndResumption() {
        val fresh = JSONObject(GeminiLiveProtocol.buildSetupJson("yue")).getJSONObject("setup")
        assertEquals("models/gemini-transcribe-live-1", fresh.getString("model"))
        assertEquals("TEXT", fresh.getJSONObject("generationConfig").getJSONArray("responseModalities").getString(0))
        val langs = fresh.getJSONObject("inputAudioTranscription").getJSONArray("languageCodes")
        assertEquals(listOf("yue-Hant-HK", "en-US"), listOf(langs.getString(0), langs.getString(1)))
        // generativelanguage.googleapis.com rejects Vertex-only `transparent` with WS 1007
        assertFalse(fresh.getJSONObject("sessionResumption").has("transparent"))
        assertFalse(fresh.getJSONObject("sessionResumption").has("handle"))

        val resumed = JSONObject(GeminiLiveProtocol.buildSetupJson("ja", "handle-xyz")).getJSONObject("setup")
        assertEquals("ja-JP", resumed.getJSONObject("inputAudioTranscription").getJSONArray("languageCodes").getString(0))
        assertFalse(resumed.getJSONObject("sessionResumption").has("transparent"))
        assertEquals("handle-xyz", resumed.getJSONObject("sessionResumption").getString("handle"))
    }

    @Test
    fun pcmEncodingIsLittleEndianAndChunkWrapsBase64() {
        val pcm = GeminiLiveProtocol.shortsToPcm16Le(shortArrayOf(0x0102, -1))
        assertEquals(4, pcm.size)
        assertEquals(0x02.toByte(), pcm[0])
        assertEquals(0x01.toByte(), pcm[1])
        assertEquals(0xFF.toByte(), pcm[2])
        assertEquals(0xFF.toByte(), pcm[3])

        val msg = JSONObject(GeminiLiveProtocol.buildAudioChunkJson(pcm))
        val audio = msg.getJSONObject("realtimeInput").getJSONObject("audio")
        assertEquals("audio/pcm;rate=16000", audio.getString("mimeType"))
        assertTrue(pcm.contentEquals(Base64.getDecoder().decode(audio.getString("data"))))
    }

    @Test
    fun parsesAllLiveServerEvents() {
        val setup = GeminiLiveProtocol.parseServerMessage("""{"setupComplete":{"sessionId":"s-1"}}""")
        assertEquals(listOf(GeminiLiveProtocol.LiveEvent.SetupComplete("s-1")), setup)

        val interim = GeminiLiveProtocol.parseServerMessage(
            """{"serverContent":{"interimInputTranscription":{"text":" 而睇返喺 Spotify"}}}"""
        )
        assertEquals(listOf(GeminiLiveProtocol.LiveEvent.Interim("而睇返喺 Spotify")), interim)

        val fin = GeminiLiveProtocol.parseServerMessage(
            """{"serverContent":{"inputTranscription":{"text":"而睇返喺 Spotify Apple Podcast 同埋 YouTube"}}}"""
        )
        assertEquals(
            listOf(GeminiLiveProtocol.LiveEvent.Final("而睇返喺 Spotify Apple Podcast 同埋 YouTube")),
            fin,
        )

        val upd = GeminiLiveProtocol.parseServerMessage(
            """{"sessionResumptionUpdate":{"newHandle":"h-99","resumable":true}}"""
        )
        assertEquals(listOf(GeminiLiveProtocol.LiveEvent.ResumptionUpdate("h-99", true)), upd)

        val goAway = GeminiLiveProtocol.parseServerMessage("""{"goAway":{"timeLeft":"30s"}}""")
        assertEquals(listOf(GeminiLiveProtocol.LiveEvent.GoAway("30s")), goAway)
    }

    @Test
    fun endToEndOkHttpWebSocketHandshakeBinaryFramesAndGoAwayResumption() {
        val server = MockWebServer()
        val setups = CopyOnWriteArrayList<JSONObject>()
        val audioFrames = CopyOnWriteArrayList<String>()
        val firstSetupSeen = CountDownLatch(1)
        val firstFinalSeen = CountDownLatch(1)
        val secondSetupSeen = CountDownLatch(1)
        val secondFinalSeen = CountDownLatch(1)

        // Connection 1: accepts setup, receives PCM, sends binary interim + text final + resumption + goAway
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val obj = JSONObject(text)
                if (obj.has("setup")) {
                    setups.add(obj.getJSONObject("setup"))
                    webSocket.send("""{"setupComplete":{"sessionId":"sess-1"}}""")
                    firstSetupSeen.countDown()
                } else if (obj.has("realtimeInput") && obj.getJSONObject("realtimeInput").has("audio")) {
                    audioFrames.add(text)
                    // Send interim as a UTF-8 BINARY frame (matching real generativelanguage Live API)
                    webSocket.send("""{"serverContent":{"interimInputTranscription":{"text":"我係阿"}}}""".encodeUtf8())
                    webSocket.send("""{"serverContent":{"inputTranscription":{"text":"我係阿Bu"}}}""")
                    webSocket.send("""{"sessionResumptionUpdate":{"newHandle":"resume-token-42","resumable":true}}""")
                    webSocket.send("""{"goAway":{"timeLeft":"5s"}}""")
                }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))

        // Connection 2: expects resumed handle, sends second final
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val obj = JSONObject(text)
                if (obj.has("setup")) {
                    setups.add(obj.getJSONObject("setup"))
                    webSocket.send("""{"setupComplete":{"sessionId":"sess-2"}}""")
                    secondSetupSeen.countDown()
                } else if (obj.has("realtimeInput") && obj.getJSONObject("realtimeInput").has("audio")) {
                    audioFrames.add(text)
                    webSocket.send("""{"serverContent":{"inputTranscription":{"text":"即係我已經唔係 Gen Z 嗰班㗎喇。"}}}""")
                }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }))

        server.start()
        try {
            val interims = CopyOnWriteArrayList<String>()
            val finals = CopyOnWriteArrayList<String>()
            val errors = CopyOnWriteArrayList<String>()
            val wsUrl = server.url("/ws").toString().replaceFirst("http://", "ws://")

            val client = GeminiLiveClient(
                urlProvider = { wsUrl },
                lang = "yue",
                onInterim = { interims.add(it) },
                onFinal = {
                    finals.add(it)
                    if (finals.size == 1) firstFinalSeen.countDown()
                    if (finals.size == 2) secondFinalSeen.countDown()
                },
                onStatus = {},
                onError = { errors.add(it) },
                initialBackoffMs = 50L,
            )

            // Sending audio BEFORE start/setupComplete must be dropped safely
            assertFalse(client.sendPcm(ByteArray(3200)))

            client.start()
            assertTrue("first setupComplete timed out", firstSetupSeen.await(5, TimeUnit.SECONDS))
            // Wait briefly for client to process setupComplete
            val deadline = System.currentTimeMillis() + 3000
            while (!client.isReady() && System.currentTimeMillis() < deadline) Thread.sleep(10)
            assertTrue(client.isReady())

            assertTrue(client.sendPcm(ByteArray(3200) { 1 }))
            assertTrue("first final timed out", firstFinalSeen.await(5, TimeUnit.SECONDS))

            // goAway must trigger automatic reconnect carrying resume-token-42
            assertTrue("second setup after goAway timed out", secondSetupSeen.await(5, TimeUnit.SECONDS))
            val deadline2 = System.currentTimeMillis() + 3000
            while (!client.isReady() && System.currentTimeMillis() < deadline2) Thread.sleep(10)
            assertTrue(client.isReady())

            assertTrue(client.sendPcm(ByteArray(3200) { 2 }))
            assertTrue("second final timed out", secondFinalSeen.await(5, TimeUnit.SECONDS))

            client.stop()

            assertEquals(listOf("我係阿"), interims)
            assertEquals(listOf("我係阿Bu", "即係我已經唔係 Gen Z 嗰班㗎喇。"), finals)
            assertTrue("unexpected errors: $errors", errors.isEmpty())
            assertEquals(2, setups.size)
            assertNull(setups[0].getJSONObject("sessionResumption").optString("handle", null)?.ifBlank { null })
            assertEquals("resume-token-42", setups[1].getJSONObject("sessionResumption").getString("handle"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun reportsAuthFailureWithModelAndStatusAndStopsRetrying() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(403).setBody("API key not valid"))
        server.start()
        try {
            val errors = CopyOnWriteArrayList<String>()
            val errLatch = CountDownLatch(1)
            val wsUrl = server.url("/ws").toString().replaceFirst("http://", "ws://")
            val client = GeminiLiveClient(
                urlProvider = { wsUrl },
                lang = "yue",
                onInterim = {},
                onFinal = {},
                onStatus = {},
                onError = { errors.add(it); errLatch.countDown() },
                initialBackoffMs = 50L,
            )
            client.start()
            assertTrue("expected 403 error callback", errLatch.await(5, TimeUnit.SECONDS))
            Thread.sleep(200)
            client.stop()
            assertEquals(1, server.requestCount)
            assertTrue(errors[0].contains("gemini-transcribe-live-1"))
            assertTrue(errors[0].contains("403"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun liveSmokeTestAgainstRealGenerativeLanguageEndpoint() {
        val key = System.getenv("GEMINI_LIVE_TEST_KEY").orEmpty().trim()
        val wavPath = System.getenv("GEMINI_LIVE_TEST_WAV").orEmpty().trim()
        assumeTrue("Set GEMINI_LIVE_TEST_KEY and GEMINI_LIVE_TEST_WAV to run live test", key.isNotEmpty() && wavPath.isNotEmpty())
        val wav = File(wavPath).readBytes()
        // Strip standard 44-byte WAV header -> raw 16 kHz mono 16-bit LE PCM
        val pcm = wav.copyOfRange(44, wav.size)

        val interims = CopyOnWriteArrayList<String>()
        val finals = CopyOnWriteArrayList<String>()
        val errors = CopyOnWriteArrayList<String>()
        val finalLatch = CountDownLatch(1)

        val client = GeminiLiveClient.forApiKey(
            apiKey = key,
            lang = "yue",
            onInterim = { interims.add(it) },
            onFinal = { finals.add(it); finalLatch.countDown() },
            onStatus = {},
            onError = { errors.add(it) },
        )
        client.start()
        try {
            val deadline = System.currentTimeMillis() + 8_000
            while (!client.isReady() && System.currentTimeMillis() < deadline) Thread.sleep(20)
            assertTrue("setupComplete timed out; errors=$errors", client.isReady())

            var offset = 0
            while (offset < pcm.size) {
                val end = minOf(offset + 3200, pcm.size)
                assertTrue(client.sendPcm(pcm.copyOfRange(offset, end)))
                offset = end
                Thread.sleep(80)
            }
            // Send 1.2 s of silence so server VAD finalizes cleanly
            val silence = ByteArray(3200)
            repeat(12) {
                client.sendPcm(silence)
                Thread.sleep(80)
            }
            assertTrue("final transcript timed out; interims=$interims errors=$errors", finalLatch.await(8, TimeUnit.SECONDS))
            assertTrue("unexpected errors: $errors", errors.isEmpty())
            assertTrue("expected interims, got none", interims.isNotEmpty())
            assertTrue("expected Spotify in final: $finals", finals.any { it.contains("Spotify") })
        } finally {
            client.stop()
        }
    }
}
