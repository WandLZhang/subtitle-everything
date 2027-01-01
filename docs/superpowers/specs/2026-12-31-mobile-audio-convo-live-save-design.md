# Mobile Audio Convo Live Vocab Capture Design

## Intent

Let the Android `mobile-audio` floating dictionary popup send a tapped Chinese word and its live subtitle context directly to Chinese Convo Live so the word appears at the front of the review queue, matching the browser dictionary and YouTube DevTools save workflow.

## Goals, Non-Goals, Anti-Goals

- **Goals:**
  - Add a `+ Convo · Canto` / `+ Convo · Mando` pill button inside the floating dictionary popup.
  - Send the tapped word, target language (derived from Listening language: `粵語` -> `cantonese`, `國語` -> `mandarin`), full subtitle line, and English translation (when available) to Convo Live's `add_vocab` action.
  - Support the server's close-match confirmation flow (`needsConfirm` + up to 3 `matches`) with per-match `Use` pills and an `Add anyway` override.
  - Add a `×` dismiss control on the popup so users can close it after saving or reviewing matches.
  - Store the Convo Live endpoint URL and bearer token in app Settings (`SharedPreferences`), never in source control.
- **Non-Goals:**
  - Japanese capture (`add_vocab` accepts `mandarin` and `cantonese` only; hide the save bar in Japanese mode).
  - Offline retry queue or local SQLite cache.
  - Changes to the Convo Live backend (the existing `add_vocab` action already schedules saved words as due now in learning step 0).
- **Anti-Goals:**
  - Hardcoding live Cloud Function URLs or bearer tokens in a public repository.
  - Stale network responses from an earlier tapped word overwriting a newly opened popup.
  - Borders or strokes around popup containers, pills, or near-match strips.

## Constraints

- Target Android minSdk 29 / targetSdk 34, Kotlin on JDK 17, zero new Gradle dependencies (use bundled OkHttp 4.12 + `org.json`).
- Public repository: zero live endpoint URLs, project IDs, or bearer tokens committed.
- Overlay window stays `FLAG_NOT_FOCUSABLE` so tapping popup buttons never steals focus from the media app underneath.
- Log full outbound request payload (never the `Authorization` header) and full HTTP response status and body for troubleshooting.
- Separate popup surfaces with tonal contrast and rounded corners (`border = 0` / zero stroke).

## Approaches

1. **Direct OkHttp client to existing `add_vocab` endpoint (selected):** Reuse OkHttp (already bundled for Gemini Live) to POST `action: "add_vocab"` with `Authorization: Bearer <token>` from `Prefs`. Zero backend work, identical semantics to the browser dictionary, testable end-to-end with `MockWebServer`.
2. **New mobile-specific endpoint or Android Intent handoff to the web app:** Rejected — adds backend surface or kicks the user out of the video/podcast app they are watching.
3. **Local capture list synced manually later:** Rejected — misses the core goal of sending a word straight to the front of Convo Live's review queue in one tap.

## Design Decisions

- **Settings (`Prefs.kt`, `activity_main.xml`, `MainActivity.kt`):**
  - Add `convo_url` (`textUri`) and `convo_token` (`textPassword`) fields under `gemini_key` in `activity_main.xml`, persisted via `Prefs.convoUrl` / `Prefs.convoToken`.
  - Call `saveSettings()` in `onPause()` as well as `startCaptions()` so pasted credentials persist even before starting captions.
- **Client (`ConvoLiveClient.kt`):**
  - Pure Kotlin helper (`targetLanguage`, `languageBadge`, `buildPayloadJson`, `parseResponse`, `save`).
  - Returns typed `SaveResult` (`Saved`, `NeedsConfirm`, `Error`).
- **Popup State Machine (`PopupSaveController.kt`):**
  - Pure Kotlin controller holding current item, monotonic `requestSeq` (drops stale responses after word switch or dismiss), in-flight double-tap guard, and `pendingForce` state for `Add anyway`.
- **Overlay UI (`CaptionOverlay.kt`):**
  - Replace single `popup: TextView` with borderless rounded `popupCard` (`#F21A1C22`, `12dp` radius): top row (`popupBody` + `×`), collapsible borderless warm strip (`#1AFFD479`, `9dp` radius) for close matches (`simplified · reason` + `Use` pill), and bottom `+ Convo · Canto/Mando` pill (`idle` `#2E7FD7FF`/`#7FD7FF`, `ok` `#336CD07F`/`#6CD07F`, `warn` `#38FFD479`/`#FFD479`, `err` `#33F2807A`/`#F2807A`).
  - `buildSpannable` resolves the tapped line's Chinese text and attached English `TextView` live at tap time so async English translations are included.
  - Bump `versionCode` `14` -> `15` and `versionName` `0.10.1` -> `0.10.2` in `mobile-audio/app/build.gradle`.
