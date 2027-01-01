package com.k2fsa.sherpa.onnx

/**
 * Pure-Kotlin state machine driving the dictionary popup's Convo Live save button and close-match
 * confirmation strip. Keeps cancellation, double-tap suppression, and force/targetDocId transitions
 * testable on the JVM without Android Views.
 */
class PopupSaveController(
    private val dispatch: (ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit) -> Unit,
    private val onState: (UiState) -> Unit,
) {
    enum class Tone { IDLE, OK, WARN, ERR }

    data class PopupItem(
        val word: String,
        val listeningLang: String,
        val sentence: String,
        val translation: String,
    )

    data class UiState(
        val visible: Boolean,
        val buttonLabel: String,
        val tone: Tone,
        val busy: Boolean,
        val matches: List<ConvoLiveClient.NearMatch>,
    )

    private var seq = 0
    private var currentItem: PopupItem? = null
    private var currentTargetLang: String? = null
    private var pendingForce = false
    private var failedMatch: ConvoLiveClient.NearMatch? = null
    private var busy = false
    private var matches: List<ConvoLiveClient.NearMatch> = emptyList()

    fun open(item: PopupItem) {
        seq++
        currentItem = item
        currentTargetLang = ConvoLiveClient.targetLanguage(item.listeningLang)
        pendingForce = false
        failedMatch = null
        busy = false
        matches = emptyList()

        val lang = currentTargetLang
        if (lang == null) {
            emit(UiState(visible = false, buttonLabel = "", tone = Tone.IDLE, busy = false, matches = emptyList()))
            return
        }
        emit(
            UiState(
                visible = true,
                buttonLabel = "+ Convo · ${ConvoLiveClient.languageBadge(lang)}",
                tone = Tone.IDLE,
                busy = false,
                matches = emptyList(),
            )
        )
    }

    fun dismiss() {
        seq++
        currentItem = null
        currentTargetLang = null
        pendingForce = false
        failedMatch = null
        busy = false
        matches = emptyList()
    }

    fun onPrimaryTap() {
        val retry = failedMatch
        if (retry != null) {
            send(force = false, targetMatch = retry)
        } else {
            send(force = pendingForce, targetMatch = null)
        }
    }

    fun onUseMatch(match: ConvoLiveClient.NearMatch) {
        send(force = false, targetMatch = match)
    }

    private fun send(force: Boolean, targetMatch: ConvoLiveClient.NearMatch?) {
        if (busy) return
        val item = currentItem ?: return
        val lang = currentTargetLang ?: return
        val mySeq = ++seq
        busy = true
        failedMatch = null
        val targetDocId = targetMatch?.id.orEmpty()
        val matchWord = targetMatch?.simplified.orEmpty()
        emit(UiState(visible = true, buttonLabel = "Saving…", tone = Tone.IDLE, busy = true, matches = matches))

        val req = ConvoLiveClient.SaveRequest(
            word = item.word,
            language = lang,
            sentence = item.sentence,
            translation = item.translation,
            force = force,
            targetDocId = targetDocId,
        )
        dispatch(req) { result ->
            if (mySeq != seq) return@dispatch
            busy = false
            when (result) {
                is ConvoLiveClient.SaveResult.NeedsConfirm -> {
                    pendingForce = true
                    failedMatch = null
                    matches = result.matches
                    emit(
                        UiState(
                            visible = true,
                            buttonLabel = "Add anyway",
                            tone = Tone.WARN,
                            busy = false,
                            matches = matches,
                        )
                    )
                }

                is ConvoLiveClient.SaveResult.Saved -> {
                    pendingForce = false
                    failedMatch = null
                    matches = emptyList()
                    val label = if (targetDocId.isNotBlank()) {
                        val w = result.simplified.ifBlank { matchWord }
                        "Updated $w ✓"
                    } else if (!result.created) {
                        "Updated ✓"
                    } else {
                        "Saved ✓"
                    }
                    emit(UiState(visible = true, buttonLabel = label, tone = Tone.OK, busy = false, matches = emptyList()))
                }

                is ConvoLiveClient.SaveResult.Error -> {
                    failedMatch = targetMatch
                    emit(
                        UiState(
                            visible = true,
                            buttonLabel = result.message.ifBlank { "Failed" },
                            tone = Tone.ERR,
                            busy = false,
                            matches = matches,
                        )
                    )
                }
            }
        }
    }

    private fun emit(state: UiState) {
        onState(state)
    }
}
