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
    private var busy = false
    private var matches: List<ConvoLiveClient.NearMatch> = emptyList()

    fun open(item: PopupItem) {
        seq++
        currentItem = item
        currentTargetLang = ConvoLiveClient.targetLanguage(item.listeningLang)
        pendingForce = false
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
        busy = false
        matches = emptyList()
    }

    fun onPrimaryTap() {
        send(force = pendingForce, targetDocId = "", matchWord = "")
    }

    fun onUseMatch(match: ConvoLiveClient.NearMatch) {
        send(force = false, targetDocId = match.id, matchWord = match.simplified)
    }

    private fun send(force: Boolean, targetDocId: String, matchWord: String) {
        if (busy) return
        val item = currentItem ?: return
        val lang = currentTargetLang ?: return
        val mySeq = ++seq
        busy = true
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
