package com.k2fsa.sherpa.onnx

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * HTTP client for Chinese Convo Live's authenticated `add_vocab` action.
 * Pure Kotlin + OkHttp + org.json so all protocol paths run under JVM unit tests.
 */
object ConvoLiveClient {
    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
    private val ALLOWED_LANGUAGES = setOf("cantonese", "mandarin")

    val defaultClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    data class NearMatch(val id: String, val simplified: String, val reason: String)

    data class SaveRequest(
        val word: String,
        val language: String,
        val sentence: String,
        val translation: String = "",
        val sourceTitle: String = "Subtitle Everything (Android)",
        val force: Boolean = false,
        val targetDocId: String = "",
    )

    sealed class SaveResult {
        data class Saved(
            val id: String,
            val simplified: String,
            val created: Boolean,
            val updatedExisting: Boolean,
        ) : SaveResult()

        data class NeedsConfirm(
            val simplified: String,
            val matches: List<NearMatch>,
        ) : SaveResult()

        data class Error(
            val message: String,
            val httpStatus: Int? = null,
        ) : SaveResult()
    }

    fun targetLanguage(listeningLang: String): String? = when (listeningLang.trim().lowercase()) {
        "yue" -> "cantonese"
        "zh" -> "mandarin"
        else -> null
    }

    fun languageBadge(language: String): String = when (language.trim().lowercase()) {
        "cantonese" -> "Canto"
        "mandarin" -> "Mando"
        else -> ""
    }

    fun buildPayloadJson(req: SaveRequest): String {
        val obj = JSONObject()
            .put("action", "add_vocab")
            .put("word", req.word.trim())
            .put("language", req.language.trim().lowercase())
            .put("sentence", req.sentence.trim())
            .put("translation", req.translation.trim())
            .put("sourceUrl", "")
            .put("sourceTitle", req.sourceTitle.trim())
        if (req.force) obj.put("force", true)
        if (req.targetDocId.isNotBlank()) obj.put("targetDocId", req.targetDocId.trim())
        return obj.toString()
    }

    fun parseResponse(httpStatus: Int, body: String): SaveResult {
        if (httpStatus !in 200..299) {
            val msg = try {
                JSONObject(body).optString("error", "").trim().ifBlank { "HTTP $httpStatus" }
            } catch (_: Exception) {
                "HTTP $httpStatus"
            }
            return SaveResult.Error(msg, httpStatus = httpStatus)
        }
        return try {
            val data = JSONObject(body)
            if (!data.optBoolean("success", false)) {
                val msg = data.optString("error", "").trim().ifBlank { "Unexpected response" }
                return SaveResult.Error(msg, httpStatus = httpStatus)
            }
            if (data.optBoolean("needsConfirm", false)) {
                val arr = data.optJSONArray("matches")
                val matches = ArrayList<NearMatch>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val m = arr.optJSONObject(i) ?: continue
                        val id = m.optString("id", "").trim()
                        val simp = m.optString("simplified", "").trim()
                        val reason = m.optString("reason", "").trim()
                        if (id.isNotEmpty() && simp.isNotEmpty()) {
                            matches.add(NearMatch(id = id, simplified = simp, reason = reason))
                        }
                    }
                }
                if (matches.isEmpty()) {
                    return SaveResult.Error("Unexpected response", httpStatus = httpStatus)
                }
                return SaveResult.NeedsConfirm(
                    simplified = data.optString("simplified", "").trim(),
                    matches = matches,
                )
            }
            val docId = data.optString("id", "").trim()
            if (docId.isEmpty()) {
                return SaveResult.Error("Unexpected response", httpStatus = httpStatus)
            }
            SaveResult.Saved(
                id = docId,
                simplified = data.optString("simplified", "").trim(),
                created = data.optBoolean("created", true),
                updatedExisting = data.optBoolean("updatedExisting", false),
            )
        } catch (e: Exception) {
            SaveResult.Error("Invalid response: ${e.message ?: e.javaClass.simpleName}", httpStatus = httpStatus)
        }
    }

    fun save(
        url: String,
        token: String,
        req: SaveRequest,
        client: OkHttpClient = defaultClient,
        log: (String) -> Unit = {},
    ): SaveResult {
        val cleanUrl = url.trim()
        val cleanToken = token.trim()
        if (cleanUrl.isEmpty() || cleanToken.isEmpty()) {
            return SaveResult.Error("Set Convo URL/token")
        }
        val lang = req.language.trim().lowercase()
        if (lang !in ALLOWED_LANGUAGES) {
            return SaveResult.Error("Unsupported language")
        }
        if (req.word.isBlank() && req.targetDocId.isBlank()) {
            return SaveResult.Error("Word is required")
        }

        val payloadJson = buildPayloadJson(req)
        log("Convo Live save request: url=$cleanUrl payload=$payloadJson")

        val builder = try {
            Request.Builder().url(cleanUrl)
        } catch (e: Exception) {
            log("Convo Live save URL parse failed: ${e.message}")
            return SaveResult.Error("Invalid Convo URL")
        }
        val httpReq = try {
            builder
                .header("Authorization", "Bearer $cleanToken")
                .post(payloadJson.toRequestBody(JSON_MEDIA))
                .build()
        } catch (e: Exception) {
            log("Convo Live save header build failed: ${e.message}")
            return SaveResult.Error("Invalid Convo token")
        }

        return try {
            client.newCall(httpReq).execute().use { resp ->
                val status = resp.code
                val respBody = resp.body?.string().orEmpty()
                log("Convo Live save response: status=$status body=$respBody")
                parseResponse(status, respBody)
            }
        } catch (e: Exception) {
            val detail = e.message ?: e.javaClass.simpleName
            log("Convo Live save network error: $detail")
            SaveResult.Error("Network error")
        }
    }
}
