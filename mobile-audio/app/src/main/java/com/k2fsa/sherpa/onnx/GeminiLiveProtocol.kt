package com.k2fsa.sherpa.onnx

import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64

/**
 * Pure-Kotlin wire protocol for Gemini Transcribe Live 1 (`BidiGenerateContent` WebSocket).
 * Zero Android framework dependencies so every JSON builder, parser, and language hint is
 * unit-tested directly on the JVM.
 */
object GeminiLiveProtocol {
    const val MODEL_NAME = "gemini-transcribe-live-1"
    const val MODEL_RESOURCE = "models/$MODEL_NAME"
    const val MIME_PCM_16K = "audio/pcm;rate=16000"

    sealed class LiveEvent {
        data class SetupComplete(val sessionId: String?) : LiveEvent()
        data class Interim(val text: String) : LiveEvent()
        data class Final(val text: String) : LiveEvent()
        data class ResumptionUpdate(val handle: String?, val resumable: Boolean) : LiveEvent()
        data class GoAway(val timeLeft: String?) : LiveEvent()
        data class ServerError(val message: String) : LiveEvent()
    }

    fun wsUrl(apiKey: String): String =
        "wss://generativelanguage.googleapis.com/ws/" +
            "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey.trim()}"

    /**
     * Explicit BCP-47 language hints + en-US for code-switching.
     * Benchmarked on 59 real HK Cantonese podcast clips: explicit yue-Hant-HK beats auto-detect
     * by +0.136 meaning and prevents slipping into written Mandarin `的`.
     */
    fun languageCodesFor(lang: String): List<String> = when (lang) {
        "zh" -> listOf("cmn-Hans-CN", "en-US")
        "ja" -> listOf("ja-JP", "en-US")
        else -> listOf("yue-Hant-HK", "en-US")
    }

    fun buildSetupJson(lang: String, resumptionHandle: String? = null): String {
        // Gemini Developer API (generativelanguage.googleapis.com) SessionResumptionConfig accepts
        // only `handle` (empty `{}` on fresh connect). `transparent` is Vertex-only and fails
        // with WS 1007 on generativelanguage.
        val resumption = JSONObject()
        if (!resumptionHandle.isNullOrBlank()) {
            resumption.put("handle", resumptionHandle)
        }
        val setup = JSONObject()
            .put("model", MODEL_RESOURCE)
            .put("generationConfig", JSONObject().put("responseModalities", JSONArray().put("TEXT")))
            .put("sessionResumption", resumption)
            .put(
                "inputAudioTranscription",
                JSONObject().put("languageCodes", JSONArray(languageCodesFor(lang)))
            )
        return JSONObject().put("setup", setup).toString()
    }

    fun buildAudioChunkJson(pcm16LeBytes: ByteArray): String {
        val b64 = Base64.getEncoder().encodeToString(pcm16LeBytes)
        return JSONObject().put(
            "realtimeInput",
            JSONObject().put(
                "audio",
                JSONObject()
                    .put("data", b64)
                    .put("mimeType", MIME_PCM_16K)
            )
        ).toString()
    }

    fun buildStreamEndJson(): String =
        JSONObject().put("realtimeInput", JSONObject().put("audioStreamEnd", true)).toString()

    /** Convert signed 16-bit PCM samples to little-endian bytes for Gemini Live API. */
    fun shortsToPcm16Le(samples: ShortArray, count: Int = samples.size): ByteArray {
        val n = count.coerceIn(0, samples.size)
        val out = ByteArray(n * 2)
        for (i in 0 until n) {
            val v = samples[i].toInt()
            out[i * 2] = (v and 0xFF).toByte()
            out[i * 2 + 1] = ((v ushr 8) and 0xFF).toByte()
        }
        return out
    }

    fun parseServerMessage(rawJson: String): List<LiveEvent> {
        val events = ArrayList<LiveEvent>(2)
        val root = try {
            JSONObject(rawJson)
        } catch (e: Exception) {
            return listOf(LiveEvent.ServerError("$MODEL_NAME invalid JSON: ${e.message}"))
        }

        root.optJSONObject("error")?.let { err ->
            val code = err.optInt("code", -1)
            val msg = err.optString("message", err.toString())
            events.add(LiveEvent.ServerError("$MODEL_NAME ($code): $msg"))
        }

        root.optJSONObject("setupComplete")?.let { sc ->
            val sid = sc.optString("sessionId", "").ifBlank { null }
            events.add(LiveEvent.SetupComplete(sid))
        }

        root.optJSONObject("sessionResumptionUpdate")?.let { upd ->
            val handle = upd.optString("newHandle", "").ifBlank { null }
            val resumable = upd.optBoolean("resumable", false)
            events.add(LiveEvent.ResumptionUpdate(handle, resumable))
        }

        root.optJSONObject("goAway")?.let { ga ->
            val left = ga.optString("timeLeft", "").ifBlank { null }
            events.add(LiveEvent.GoAway(left))
        }

        root.optJSONObject("serverContent")?.let { content ->
            content.optJSONObject("interimInputTranscription")?.let { interim ->
                val text = interim.optString("text", "").trim()
                if (text.isNotEmpty()) events.add(LiveEvent.Interim(text))
            }
            content.optJSONObject("inputTranscription")?.let { fin ->
                val text = fin.optString("text", "").trim()
                if (text.isNotEmpty()) events.add(LiveEvent.Final(text))
            }
        }

        return events
    }
}
