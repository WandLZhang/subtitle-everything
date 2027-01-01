package com.k2fsa.sherpa.onnx

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PopupSaveControllerTest {

    @Test
    fun initializesVisibilityAndBadgeFromListeningLanguage() {
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(dispatch = { _, _ -> }, onState = { states.add(it) })

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "今晚煲冬瓜湯", "Winter melon soup"))
        assertEquals(
            PopupSaveController.UiState(
                visible = true,
                buttonLabel = "+ Convo · Canto",
                tone = PopupSaveController.Tone.IDLE,
                busy = false,
                matches = emptyList(),
            ),
            states.last(),
        )

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "zh", "今天煮冬瓜汤", ""))
        assertEquals("+ Convo · Mando", states.last().buttonLabel)
        assertTrue(states.last().visible)

        ctrl.open(PopupSaveController.PopupItem("食べる", "ja", "ご飯を食べる", ""))
        assertFalse(states.last().visible)
    }

    @Test
    fun primaryTapSavesNewAndExistingExactMatchWords() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "今晚煲冬瓜湯", "Winter melon soup"))
        ctrl.onPrimaryTap()
        assertEquals(1, calls.size)
        assertEquals("Saving…", states.last().buttonLabel)
        assertTrue(states.last().busy)
        assertEquals("cantonese", calls[0].first.language)
        assertEquals("今晚煲冬瓜湯", calls[0].first.sentence)
        assertEquals("Winter melon soup", calls[0].first.translation)
        assertFalse(calls[0].first.force)

        calls[0].second(ConvoLiveClient.SaveResult.Saved("id-1", "冬瓜", created = true, updatedExisting = false))
        assertEquals("Saved ✓", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.OK, states.last().tone)
        assertFalse(states.last().busy)

        // Existing exact match -> Updated ✓
        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "再煲冬瓜湯", ""))
        ctrl.onPrimaryTap()
        calls[1].second(ConvoLiveClient.SaveResult.Saved("id-1", "冬瓜", created = false, updatedExisting = false))
        assertEquals("Updated ✓", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.OK, states.last().tone)
    }

    @Test
    fun nearMatchShowsStripAndAllowsAddAnywayOrUseMatch() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )
        val matches = listOf(
            ConvoLiveClient.NearMatch("doc-1", "完备", "morphological variant"),
            ConvoLiveClient.NearMatch("doc-2", "完整", "close synonym"),
        )

        // Branch 1: NeedsConfirm -> Add anyway (force = true)
        ctrl.open(PopupSaveController.PopupItem("完備性", "zh", "系统的完备性", ""))
        ctrl.onPrimaryTap()
        calls[0].second(ConvoLiveClient.SaveResult.NeedsConfirm("完备性", matches))
        assertEquals("Add anyway", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.WARN, states.last().tone)
        assertEquals(matches, states.last().matches)
        assertFalse(states.last().busy)

        ctrl.onPrimaryTap()
        assertEquals(2, calls.size)
        assertTrue(calls[1].first.force)
        assertEquals("", calls[1].first.targetDocId)
        calls[1].second(ConvoLiveClient.SaveResult.Saved("doc-new", "完备性", created = true, updatedExisting = false))
        assertEquals("Saved ✓", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.OK, states.last().tone)
        assertTrue(states.last().matches.isEmpty())

        // Branch 2: NeedsConfirm -> Use existing match (targetDocId)
        ctrl.open(PopupSaveController.PopupItem("完備性", "zh", "系统的完备性", ""))
        ctrl.onPrimaryTap()
        calls[2].second(ConvoLiveClient.SaveResult.NeedsConfirm("完备性", matches))
        ctrl.onUseMatch(matches[0])
        assertEquals(4, calls.size)
        assertEquals("doc-1", calls[3].first.targetDocId)
        assertFalse(calls[3].first.force)
        calls[3].second(ConvoLiveClient.SaveResult.Saved("doc-1", "完备", created = false, updatedExisting = true))
        assertEquals("Updated 完备 ✓", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.OK, states.last().tone)
        assertTrue(states.last().matches.isEmpty())
    }

    @Test
    fun doubleTapWhileSavingIsIgnored() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val ctrl = PopupSaveController(dispatch = { req, cb -> calls.add(req to cb) }, onState = {})

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "煲冬瓜湯", ""))
        ctrl.onPrimaryTap()
        ctrl.onPrimaryTap()
        assertEquals(1, calls.size)
    }

    @Test
    fun staleResponseAfterSwitchingWordIsIgnored() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "今晚煲冬瓜湯", ""))
        ctrl.onPrimaryTap()
        val staleCallback = calls[0].second

        // Switch to another word while first save is still in flight
        ctrl.open(PopupSaveController.PopupItem("西瓜", "yue", "食西瓜", ""))
        val countBeforeStale = states.size

        staleCallback(
            ConvoLiveClient.SaveResult.NeedsConfirm(
                "冬瓜",
                listOf(ConvoLiveClient.NearMatch("doc-old", "冬瓜盅", "related")),
            )
        )
        assertEquals(countBeforeStale, states.size)
        assertEquals("+ Convo · Canto", states.last().buttonLabel)
        assertTrue(states.last().matches.isEmpty())
    }

    @Test
    fun dismissDuringInFlightSaveDropsLateResult() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "今晚煲冬瓜湯", ""))
        ctrl.onPrimaryTap()
        ctrl.dismiss()
        val countAfterDismiss = states.size

        calls[0].second(ConvoLiveClient.SaveResult.Saved("id-1", "冬瓜", created = true, updatedExisting = false))
        assertEquals(countAfterDismiss, states.size)
    }

    @Test
    fun errorStateShowsMessageAndAllowsRetry() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )

        ctrl.open(PopupSaveController.PopupItem("冬瓜", "yue", "今晚煲冬瓜湯", ""))
        ctrl.onPrimaryTap()
        calls[0].second(ConvoLiveClient.SaveResult.Error("Set Convo URL/token"))
        assertEquals("Set Convo URL/token", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.ERR, states.last().tone)
        assertFalse(states.last().busy)

        ctrl.onPrimaryTap()
        assertEquals(2, calls.size)
        assertEquals("Saving…", states.last().buttonLabel)
    }

    @Test
    fun retryingAfterFailedUseMatchRetriesThatMatchInsteadOfForceCreating() {
        val calls = ArrayList<Pair<ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit>>()
        val states = ArrayList<PopupSaveController.UiState>()
        val ctrl = PopupSaveController(
            dispatch = { req, cb -> calls.add(req to cb) },
            onState = { states.add(it) },
        )
        val match = ConvoLiveClient.NearMatch("doc-1", "完备", "morphological variant")

        ctrl.open(PopupSaveController.PopupItem("完備性", "zh", "系统的完备性", ""))
        ctrl.onPrimaryTap()
        calls[0].second(ConvoLiveClient.SaveResult.NeedsConfirm("完备性", listOf(match)))

        ctrl.onUseMatch(match)
        calls[1].second(ConvoLiveClient.SaveResult.Error("Network error"))
        assertEquals("Network error", states.last().buttonLabel)
        assertEquals(PopupSaveController.Tone.ERR, states.last().tone)

        // Tapping the error pill retries the failed Use action instead of force-creating a duplicate.
        ctrl.onPrimaryTap()
        assertEquals(3, calls.size)
        assertEquals("doc-1", calls[2].first.targetDocId)
        assertFalse(calls[2].first.force)
    }
}
