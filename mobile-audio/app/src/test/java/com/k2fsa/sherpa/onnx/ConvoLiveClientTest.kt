package com.k2fsa.sherpa.onnx

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConvoLiveClientTest {

    @Test
    fun mapsListeningLanguageAndBadge() {
        assertEquals("cantonese", ConvoLiveClient.targetLanguage("yue"))
        assertEquals("mandarin", ConvoLiveClient.targetLanguage("zh"))
        assertNull(ConvoLiveClient.targetLanguage("ja"))
        assertNull(ConvoLiveClient.targetLanguage(""))

        assertEquals("Canto", ConvoLiveClient.languageBadge("cantonese"))
        assertEquals("Mando", ConvoLiveClient.languageBadge("mandarin"))
        assertEquals("", ConvoLiveClient.languageBadge("japanese"))
    }

    @Test
    fun buildsExpectedAddVocabPayloadJson() {
        val plain = JSONObject(
            ConvoLiveClient.buildPayloadJson(
                ConvoLiveClient.SaveRequest(
                    word = "冬瓜",
                    language = "cantonese",
                    sentence = "今晚煲冬瓜湯",
                    translation = "Making winter melon soup tonight",
                )
            )
        )
        assertEquals("add_vocab", plain.getString("action"))
        assertEquals("冬瓜", plain.getString("word"))
        assertEquals("cantonese", plain.getString("language"))
        assertEquals("今晚煲冬瓜湯", plain.getString("sentence"))
        assertEquals("Making winter melon soup tonight", plain.getString("translation"))
        assertEquals("", plain.getString("sourceUrl"))
        assertEquals("Subtitle Everything (Android)", plain.getString("sourceTitle"))
        assertFalse(plain.has("force"))
        assertFalse(plain.has("targetDocId"))

        val forced = JSONObject(
            ConvoLiveClient.buildPayloadJson(
                ConvoLiveClient.SaveRequest(
                    word = "冬瓜",
                    language = "cantonese",
                    sentence = "今晚煲冬瓜湯",
                    force = true,
                )
            )
        )
        assertTrue(forced.getBoolean("force"))
        assertFalse(forced.has("targetDocId"))

        val targeted = JSONObject(
            ConvoLiveClient.buildPayloadJson(
                ConvoLiveClient.SaveRequest(
                    word = "冬瓜",
                    language = "mandarin",
                    sentence = "今天煮冬瓜汤",
                    targetDocId = "doc-42",
                )
            )
        )
        assertEquals("doc-42", targeted.getString("targetDocId"))
        assertFalse(targeted.has("force"))
    }

    @Test
    fun missingUrlOrTokenFailsWithoutHttpCall() {
        val server = MockWebServer()
        server.start()
        try {
            val req = ConvoLiveClient.SaveRequest(word = "冬瓜", language = "cantonese", sentence = "煲冬瓜湯")
            val r1 = ConvoLiveClient.save(url = "", token = "tok-123", req = req)
            assertEquals(ConvoLiveClient.SaveResult.Error("Set Convo URL/token"), r1)

            val r2 = ConvoLiveClient.save(url = server.url("/add").toString(), token = "   ", req = req)
            assertEquals(ConvoLiveClient.SaveResult.Error("Set Convo URL/token"), r2)

            assertEquals(0, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun savesWordAndLogsPayloadWithoutBearerToken() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"success":true,"id":"abc123","simplified":"冬瓜","language":"cantonese","created":true}""")
        )
        server.start()
        try {
            val logs = ArrayList<String>()
            val secretToken = "super-secret-bearer-token-xyz"
            val result = ConvoLiveClient.save(
                url = server.url("/convo_live_update_review_time").toString(),
                token = secretToken,
                req = ConvoLiveClient.SaveRequest(
                    word = "冬瓜",
                    language = "cantonese",
                    sentence = "今晚煲冬瓜湯",
                    translation = "Winter melon soup tonight",
                ),
                client = OkHttpClient(),
                log = { logs.add(it) },
            )

            assertEquals(
                ConvoLiveClient.SaveResult.Saved(
                    id = "abc123",
                    simplified = "冬瓜",
                    created = true,
                    updatedExisting = false,
                ),
                result,
            )

            val recorded = server.takeRequest()
            assertEquals("POST", recorded.method)
            assertEquals("Bearer $secretToken", recorded.getHeader("Authorization"))
            assertTrue(recorded.getHeader("Content-Type")!!.startsWith("application/json"))
            val sent = JSONObject(recorded.body.readUtf8())
            assertEquals("add_vocab", sent.getString("action"))
            assertEquals("冬瓜", sent.getString("word"))
            assertEquals("今晚煲冬瓜湯", sent.getString("sentence"))
            assertEquals("Winter melon soup tonight", sent.getString("translation"))

            assertTrue("expected request and response log lines", logs.size >= 2)
            assertTrue("request payload should be logged", logs.any { it.contains("冬瓜") && it.contains("add_vocab") })
            assertTrue("response body should be logged", logs.any { it.contains("200") && it.contains("abc123") })
            assertFalse("bearer token must never be logged", logs.any { it.contains(secretToken) })
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun parsesNearMatchAndSupportsTargetDocIdAndForceFollowUps() {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{"success":true,"needsConfirm":true,"created":false,"simplified":"完备性","language":"mandarin","matches":[{"id":"doc-1","simplified":"完备","reason":"morphological variant"},{"id":"doc-2","simplified":"完整","reason":"close synonym"}]}"""
                )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"success":true,"id":"doc-1","simplified":"完备","language":"mandarin","created":false,"updatedExisting":true}""")
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"success":true,"id":"doc-new","simplified":"完备性","language":"mandarin","created":true}""")
        )
        server.start()
        try {
            val url = server.url("/add").toString()
            val baseReq = ConvoLiveClient.SaveRequest(word = "完備性", language = "mandarin", sentence = "系统的完备性")

            val first = ConvoLiveClient.save(url, "tok", baseReq)
            assertEquals(
                ConvoLiveClient.SaveResult.NeedsConfirm(
                    simplified = "完备性",
                    matches = listOf(
                        ConvoLiveClient.NearMatch("doc-1", "完备", "morphological variant"),
                        ConvoLiveClient.NearMatch("doc-2", "完整", "close synonym"),
                    ),
                ),
                first,
            )

            val useExisting = ConvoLiveClient.save(url, "tok", baseReq.copy(targetDocId = "doc-1"))
            assertEquals(
                ConvoLiveClient.SaveResult.Saved("doc-1", "完备", created = false, updatedExisting = true),
                useExisting,
            )
            val useBody = JSONObject(server.takeRequest().body.readUtf8())
            assertFalse(useBody.has("targetDocId")) // first request
            val secondBody = JSONObject(server.takeRequest().body.readUtf8())
            assertEquals("doc-1", secondBody.getString("targetDocId"))

            val forced = ConvoLiveClient.save(url, "tok", baseReq.copy(force = true))
            assertEquals(
                ConvoLiveClient.SaveResult.Saved("doc-new", "完备性", created = true, updatedExisting = false),
                forced,
            )
            val thirdBody = JSONObject(server.takeRequest().body.readUtf8())
            assertTrue(thirdBody.getBoolean("force"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun handlesHttpErrorsAndNetworkFailures() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"unauthorized"}"""))
        server.enqueue(MockResponse().setResponseCode(502).setBody("<html>Bad Gateway</html>"))
        server.start()
        val url = server.url("/add").toString()
        val req = ConvoLiveClient.SaveRequest(word = "冬瓜", language = "cantonese", sentence = "煲冬瓜湯")
        try {
            assertEquals(
                ConvoLiveClient.SaveResult.Error("unauthorized", httpStatus = 401),
                ConvoLiveClient.save(url, "bad-tok", req),
            )
            assertEquals(
                ConvoLiveClient.SaveResult.Error("HTTP 502", httpStatus = 502),
                ConvoLiveClient.save(url, "tok", req),
            )
        } finally {
            server.shutdown()
        }

        // Server is shut down -> connection refused / network failure
        val netErr = ConvoLiveClient.save(url, "tok", req)
        assertEquals(ConvoLiveClient.SaveResult.Error("Network error"), netErr)
    }

    @Test
    fun rejects200JsonMissingSuccessOrIdOrEmptyNearMatches() {
        assertEquals(
            ConvoLiveClient.SaveResult.Error("bad request", httpStatus = 200),
            ConvoLiveClient.parseResponse(200, """{"success":false,"error":"bad request"}"""),
        )
        assertEquals(
            ConvoLiveClient.SaveResult.Error("Unexpected response", httpStatus = 200),
            ConvoLiveClient.parseResponse(200, """{}"""),
        )
        assertEquals(
            ConvoLiveClient.SaveResult.Error("Unexpected response", httpStatus = 200),
            ConvoLiveClient.parseResponse(200, """{"success":true,"simplified":"冬瓜"}"""),
        )
        assertEquals(
            ConvoLiveClient.SaveResult.Error("Unexpected response", httpStatus = 200),
            ConvoLiveClient.parseResponse(
                200,
                """{"success":true,"needsConfirm":true,"created":false,"simplified":"完备性","matches":[]}""",
            ),
        )
    }

    @Test
    fun distinguishesInvalidUrlFromInvalidTokenHeader() {
        val req = ConvoLiveClient.SaveRequest(word = "冬瓜", language = "cantonese", sentence = "煲冬瓜湯")
        assertEquals(
            ConvoLiveClient.SaveResult.Error("Invalid Convo URL"),
            ConvoLiveClient.save("not a url", "valid-tok", req),
        )
        assertEquals(
            ConvoLiveClient.SaveResult.Error("Invalid Convo token"),
            ConvoLiveClient.save("https://example.com/add", "bad\ntoken", req),
        )
    }
}
