# Mobile Audio Convo Live Vocab Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add one-tap "send to Chinese Convo Live" vocab capture (with near-match confirmation) to the Android `mobile-audio` floating dictionary popup.

**Architecture:** Extract pure-Kotlin `ConvoLiveClient` (OkHttp + `org.json`) and `PopupSaveController` (save/near-match/cancellation state machine) so all protocol and concurrency edge cases run fast under JVM JUnit + `MockWebServer`. Wire `Prefs`/`MainActivity` settings and upgrade `CaptionOverlay`'s popup into a borderless dark panel consuming both units.

**Tech Stack:** Kotlin, Android SDK 34 (minSdk 29), OkHttp 4.12, `org.json`, JUnit 4, OkHttp `MockWebServer`.

**Spec:** `docs/superpowers/specs/2026-12-31-mobile-audio-convo-live-save-design.md`

## Global Constraints

- Android minSdk 29 / targetSdk 34, JDK 17, zero new Gradle dependencies.
- Public repo: zero hardcoded live `*.cloudfunctions.net` / `*.run.app` URLs, project IDs, or bearer tokens.
- Log full request JSON payload (never the bearer token) and full HTTP response status and body.
- Borderless UI surfaces only (`0` stroke width on cards, pills, and near-match strips).
- Run `./gradlew :app:testDebugUnitTest :app:assembleDebug --no-daemon` with `JAVA_HOME=/usr/lib/jvm/temurin-17-jdk-amd64` and `ANDROID_HOME=/home/user/android-sdk`.

## Review Focus

1. **Stale response after switching words mid-flight:** Tapping word B while word A's HTTP call is pending must ignore word A's late response so word B's popup never shows word A's status or matches (pinned in `PopupSaveControllerTest.staleResponseAfterSwitchingWordIsIgnored`).
2. **Double-tap while `Saving…` is in flight:** A second tap before the first call settles must not fire a duplicate HTTP request (pinned in `PopupSaveControllerTest.doubleTapWhileSavingIsIgnored`).
3. **Dismissing popup mid-flight:** Closing the popup while a save is pending must ignore the late callback cleanly (pinned in `PopupSaveControllerTest.dismissDuringInFlightSaveDropsLateResult`).
4. **Missing Settings URL or token:** Tapping save before configuring Settings must return `"Set Convo URL/token"` with zero network requests (pinned in `ConvoLiveClientTest.missingUrlOrTokenFailsWithoutHttpCall`).
5. **Non-JSON / HTTP error / network exception responses:** Server 502 HTML or unreachable host must surface a clean error label instead of throwing an uncaught exception (pinned in `ConvoLiveClientTest.handlesHttpErrorsAndNetworkFailures`).

---

### Task 1: `ConvoLiveClient` HTTP Save Client (TDD)

**Files:**
- Create: `mobile-audio/app/src/test/java/com/k2fsa/sherpa/onnx/ConvoLiveClientTest.kt`
- Create: `mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/ConvoLiveClient.kt`

**Interfaces:**
- Produces:
  - `ConvoLiveClient.NearMatch(id: String, simplified: String, reason: String)`
  - `ConvoLiveClient.SaveRequest(word: String, language: String, sentence: String, translation: String = "", sourceTitle: String = "Subtitle Everything (Android)", force: Boolean = false, targetDocId: String = "")`
  - `ConvoLiveClient.SaveResult` (`Saved`, `NeedsConfirm`, `Error`)
  - `ConvoLiveClient.targetLanguage(listeningLang: String): String?`
  - `ConvoLiveClient.languageBadge(language: String): String`
  - `ConvoLiveClient.buildPayloadJson(req: SaveRequest): String`
  - `ConvoLiveClient.parseResponse(httpStatus: Int, body: String): SaveResult`
  - `ConvoLiveClient.save(url: String, token: String, req: SaveRequest, client: OkHttpClient = defaultClient, log: (String) -> Unit = {}): SaveResult`

- [ ] **Step 1:** Write failing tests in `ConvoLiveClientTest.kt` covering language mapping, payload JSON, missing URL/token, 200 created/updated, 200 `needsConfirm` + `matches`, `targetDocId` / `force` follow-ups, HTTP 401/500/502, network failures, and payload/response logging without leaking the bearer token.
- [ ] **Step 2:** Run `:app:testDebugUnitTest --tests "*ConvoLiveClientTest*"` and verify it fails because `ConvoLiveClient` does not exist.
- [ ] **Step 3:** Implement minimal `ConvoLiveClient.kt` using OkHttp + `org.json`.
- [ ] **Step 4:** Re-run `:app:testDebugUnitTest --tests "*ConvoLiveClientTest*"` and confirm all tests pass.
- [ ] **Step 5:** Commit `ConvoLiveClient.kt` and `ConvoLiveClientTest.kt`.

---

### Task 2: `PopupSaveController` State Machine (TDD)

**Files:**
- Create: `mobile-audio/app/src/test/java/com/k2fsa/sherpa/onnx/PopupSaveControllerTest.kt`
- Create: `mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/PopupSaveController.kt`

**Interfaces:**
- Consumes: `ConvoLiveClient.SaveRequest`, `ConvoLiveClient.SaveResult`, `ConvoLiveClient.NearMatch`, `ConvoLiveClient.targetLanguage`, `ConvoLiveClient.languageBadge`
- Produces:
  - `PopupSaveController.Tone` (`IDLE`, `OK`, `WARN`, `ERR`)
  - `PopupSaveController.UiState(visible: Boolean, buttonLabel: String, tone: Tone, busy: Boolean, matches: List<ConvoLiveClient.NearMatch>)`
  - `PopupSaveController.PopupItem(word: String, listeningLang: String, sentence: String, translation: String)`
  - `PopupSaveController(dispatch: (ConvoLiveClient.SaveRequest, (ConvoLiveClient.SaveResult) -> Unit) -> Unit, onState: (UiState) -> Unit)`
  - `open(item: PopupItem)`, `dismiss()`, `onPrimaryTap()`, `onUseMatch(match: ConvoLiveClient.NearMatch)`

- [ ] **Step 1:** Write failing tests in `PopupSaveControllerTest.kt` covering Cantonese/Mandarin/Japanese initial state, save created/updated, near-match -> `Add anyway` (`force = true`), near-match -> `Use` (`targetDocId`), double-tap while saving, stale response after word switch, stale response after `dismiss()`, and retry after error.
- [ ] **Step 2:** Run `:app:testDebugUnitTest --tests "*PopupSaveControllerTest*"` and verify it fails because `PopupSaveController` does not exist.
- [ ] **Step 3:** Implement minimal `PopupSaveController.kt`.
- [ ] **Step 4:** Re-run `:app:testDebugUnitTest --tests "*PopupSaveControllerTest*"` and confirm all tests pass.
- [ ] **Step 5:** Commit `PopupSaveController.kt` and `PopupSaveControllerTest.kt`.

---

### Task 3: Settings UI, Borderless Popup Overlay, Version Bump, and Docs

**Files:**
- Modify: `mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/Prefs.kt`
- Modify: `mobile-audio/app/src/main/res/layout/activity_main.xml`
- Modify: `mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/MainActivity.kt`
- Modify: `mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/CaptionOverlay.kt`
- Modify: `mobile-audio/app/build.gradle`
- Modify: `mobile-audio/README.md`

**Interfaces:**
- Consumes: `ConvoLiveClient`, `PopupSaveController`
- Produces:
  - `Prefs.convoUrl(c)` / `Prefs.setConvoUrl(c, v)`
  - `Prefs.convoToken(c)` / `Prefs.setConvoToken(c, v)`
  - Upgraded borderless `CaptionOverlay` popup with `×`, `+ Convo · Canto/Mando`, and close-match strip

- [ ] **Step 1:** Add `convoUrl` and `convoToken` to `Prefs.kt`, fields in `activity_main.xml`, and load/save in `MainActivity.kt` (`onCreate`, `saveSettings`, `onPause`).
- [ ] **Step 2:** Upgrade `CaptionOverlay.kt` popup to borderless rounded `popupCard` driven by `PopupSaveController`, capture line Chinese + async English at tap time, execute `ConvoLiveClient.save` on a background executor, log full payload/response via `Log.i`, and clean up executor in `hide()`.
- [ ] **Step 3:** Bump `versionCode` `14` -> `15` and `versionName` `"0.10.1"` -> `"0.10.2"` in `mobile-audio/app/build.gradle`, and document the new Settings + popup button in `mobile-audio/README.md`.
- [ ] **Step 4:** Run full `./gradlew :app:testDebugUnitTest :app:assembleDebug --no-daemon` and verify 0 test failures and APK output exists.
- [ ] **Step 5:** Commit changes cleanly, run secret scan on full diff, and push to `origin/master`.
