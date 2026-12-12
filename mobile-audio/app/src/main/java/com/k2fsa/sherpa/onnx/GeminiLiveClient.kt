package com.k2fsa.sherpa.onnx

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Streaming WebSocket client for Gemini Transcribe Live 1 (`gemini-transcribe-live-1`).
 *
 * Protocol invariants verified live:
 *  - Waits for `setupComplete` before sending any `realtimeInput` PCM frames (early audio cancels
 *    the session).
 *  - Decodes BOTH text and UTF-8 binary WebSocket frames (the Live API often sends JSON inside
 *    binary frames).
 *  - Saves `sessionResumptionUpdate.newHandle` and transparently reconnects on `goAway` or
 *    transient drops so sessions continue past the 10-minute single-connection limit.
 */
class GeminiLiveClient(
    private val urlProvider: () -> String,
    private val lang: String,
    private val onInterim: (String) -> Unit,
    private val onFinal: (String) -> Unit,
    private val onStatus: (String) -> Unit,
    private val onError: (String) -> Unit,
    private val log: (String) -> Unit = {},
    private val client: OkHttpClient = defaultClient(),
    private val initialBackoffMs: Long = 500L,
    private val maxBackoffMs: Long = 5_000L,
) {
    companion object {
        fun forApiKey(
            apiKey: String,
            lang: String,
            onInterim: (String) -> Unit,
            onFinal: (String) -> Unit,
            onStatus: (String) -> Unit,
            onError: (String) -> Unit,
            log: (String) -> Unit = {},
        ) = GeminiLiveClient(
            urlProvider = { GeminiLiveProtocol.wsUrl(apiKey) },
            lang = lang,
            onInterim = onInterim,
            onFinal = onFinal,
            onStatus = onStatus,
            onError = onError,
            log = log,
        )

        private fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS) // streaming WebSocket must not read-timeout
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
    }

    private val running = AtomicBoolean(false)
    private val setupReady = AtomicBoolean(false)
    private val reconnecting = AtomicBoolean(false)
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "gemini-live-reconnect").apply { isDaemon = true }
    }

    @Volatile private var ws: WebSocket? = null
    @Volatile private var resumptionHandle: String? = null
    @Volatile private var backoffMs: Long = initialBackoffMs

    fun start() {
        if (!running.compareAndSet(false, true)) return
        backoffMs = initialBackoffMs
        connect()
    }

    fun isReady(): Boolean = running.get() && setupReady.get()

    /** Send a 16 kHz mono 16-bit little-endian PCM chunk. Drops silently until setupComplete. */
    fun sendPcm(pcm16LeBytes: ByteArray): Boolean {
        if (!running.get() || !setupReady.get() || pcm16LeBytes.isEmpty()) return false
        val socket = ws ?: return false
        return socket.send(GeminiLiveProtocol.buildAudioChunkJson(pcm16LeBytes))
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        setupReady.set(false)
        val socket = ws
        ws = null
        if (socket != null) {
            try { socket.send(GeminiLiveProtocol.buildStreamEndJson()) } catch (_: Exception) {}
            try { socket.close(1000, "stopped") } catch (_: Exception) {}
        }
        scheduler.shutdownNow()
    }

    private fun connect() {
        if (!running.get()) return
        setupReady.set(false)
        val url = urlProvider()
        val req = Request.Builder().url(url).build()
        log("connecting lang=$lang hasHandle=${resumptionHandle != null}")
        onStatus(if (resumptionHandle == null) "Connecting to Gemini Live…" else "Reconnecting Gemini Live…")

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!running.get()) { webSocket.close(1000, "stopped"); return }
                val setupJson = GeminiLiveProtocol.buildSetupJson(lang, resumptionHandle)
                log("ws open (${response.code}); sending setup: $setupJson")
                webSocket.send(setupJson)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handlePayload(webSocket, text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                handlePayload(webSocket, bytes.utf8())
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                log("ws closing code=$code reason=$reason")
                webSocket.close(code, reason)
                if (webSocket === ws && running.get()) {
                    setupReady.set(false)
                    if (code != 1000) {
                        onError("${GeminiLiveProtocol.MODEL_NAME} closed ($code): ${reason.ifBlank { "no reason" }}")
                    }
                    // 1007 = invalid payload/schema; retrying the same setup won't recover
                    if (code == 1007) {
                        running.set(false)
                        return
                    }
                    scheduleReconnect(immediate = (code == 1000))
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                log("ws closed code=$code reason=$reason")
                if (webSocket === ws && running.get()) {
                    setupReady.set(false)
                    scheduleReconnect(immediate = (code == 1000))
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val status = response?.code
                val body = try { response?.body?.string()?.take(300) } catch (_: Exception) { null }
                val detail = buildString {
                    append(GeminiLiveProtocol.MODEL_NAME)
                    if (status != null) append(" HTTP $status")
                    append(": ").append(t.message ?: t.javaClass.simpleName)
                    if (!body.isNullOrBlank()) append(" — ").append(body)
                }
                log("ws failure: $detail")
                if (webSocket === ws && running.get()) {
                    setupReady.set(false)
                    onError(detail)
                    // 401/403 bad key: stop retry loop instead of hammering the API
                    if (status == 401 || status == 403) {
                        running.set(false)
                        return
                    }
                    scheduleReconnect(immediate = false)
                }
            }
        }
        ws = client.newWebSocket(req, listener)
    }

    private fun handlePayload(webSocket: WebSocket, raw: String) {
        if (!running.get() || webSocket !== ws) return
        log("ws recv: ${raw.take(300)}")
        for (ev in GeminiLiveProtocol.parseServerMessage(raw)) {
            when (ev) {
                is GeminiLiveProtocol.LiveEvent.SetupComplete -> {
                    backoffMs = initialBackoffMs
                    reconnecting.set(false)
                    setupReady.set(true)
                    onStatus("Listening (Gemini Live)… play some audio.")
                }
                is GeminiLiveProtocol.LiveEvent.Interim -> onInterim(ev.text)
                is GeminiLiveProtocol.LiveEvent.Final -> onFinal(ev.text)
                is GeminiLiveProtocol.LiveEvent.ResumptionUpdate -> {
                    if (ev.resumable && !ev.handle.isNullOrBlank()) {
                        resumptionHandle = ev.handle
                    }
                }
                is GeminiLiveProtocol.LiveEvent.GoAway -> {
                    log("goAway received (timeLeft=${ev.timeLeft}); reconnecting with handle")
                    setupReady.set(false)
                    val old = ws
                    ws = null
                    try { old?.close(1000, "goAway reconnect") } catch (_: Exception) {}
                    scheduleReconnect(immediate = true)
                }
                is GeminiLiveProtocol.LiveEvent.ServerError -> onError(ev.message)
            }
        }
    }

    private fun scheduleReconnect(immediate: Boolean) {
        if (!running.get()) return
        if (!reconnecting.compareAndSet(false, true)) return
        val delay = if (immediate) 0L else backoffMs.also {
            backoffMs = (backoffMs * 2).coerceAtMost(maxBackoffMs)
        }
        try {
            scheduler.schedule({
                reconnecting.set(false)
                if (running.get()) connect()
            }, delay, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
            reconnecting.set(false)
        }
    }
}
