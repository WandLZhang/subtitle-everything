# mobile-audio

Live **Cantonese / Mandarin / Japanese captions for any audio playing on your Android phone**
— podcasts, hkanime in a browser, YouTube — captured from the phone's **internal audio** (not
the mic), transcribed **on-device** (SenseVoice, the multilingual zh-en-ja-ko-yue model), shown
in a **streaming** floating overlay (partials while speaking + the last 2 finalized lines) with a
**tap-a-word dictionary** and an **optional Gemini English line**. A per-session **transcript** is
saved and shareable.

- **Cantonese** → HK-traditional, tap-word gives **jyutping** (toggle pinyin) + English (CC-CEDICT/CC-Canto).
- **Mandarin** → **pinyin** + English (same dict, both trad/simp keyed).
- **Japanese** → **kana reading** + English (**JMdict**).

Part of **[subtitle-everything](../README.md)**. Android's built-in Live Caption has no
Cantonese/these languages; Live Transcribe is mic-only. This fills that gap.

## Install (no Android Studio needed)
1. On the phone, download **`app-debug.apk`** from the repo's
   [Releases](https://github.com/WandLZhang/subtitle-everything/releases) (tag `mobile-audio-latest`).
2. Open it; allow "install unknown apps" if prompted.
3. Launch **Subtitle Everything**, grant **microphone** + **notifications**, and **Display over
   other apps** when asked.
4. Tap **Start captions** → accept the **screen/audio capture** prompt (that's how Android exposes
   internal audio). First run downloads the model (about 230 MB — use Wi-Fi).
5. Play a podcast / hkanime. Captions float on top. **Drag** by the top handle; **tap a word** for
   its reading + meaning. Toggle **Jyutping/Pinyin** and the **English line** (needs a key) in the app.

Requires Android 10+ (arm64); built for the Pixel 7a (Android 16).

## How it works
`MediaProjection` + `AudioPlaybackCapture` → 16 kHz PCM → **Silero VAD** segments utterances →
**SenseVoice** (sherpa-onnx, on-device) → **OpenCC** to HK-traditional → overlay. Dictionary is the
same public GCS blob as the webplayer tool. English (optional) is **Gemini flash-lite**.

## Settings
- **Transcription engine** — **On-device (SenseVoice)** is the free offline default; **Cloud live (Gemini Transcribe Live 1)** streams word-by-word captions over WebSocket directly from your Gemini API key (native HK traditional, fixes `系`, handles English code-switching, auto-resumes past 10 min).
- **Gemini API key** — enables the English line and/or Cloud live captions ([AI Studio key](https://aistudio.google.com/apikey)); stored locally, never leaves the device except to Google.
- **Chinese Convo Live (URL + bearer token)** — optional. Enables the **`+ Convo · Canto/Mando`** pill inside the dictionary popup to queue a tapped word and its subtitle line as the next review item (with close-match confirmation before creating a duplicate).
- **Show English translation** — on/off.
- **Reading** — Jyutping (default) or Pinyin.

## Build from source
```bash
cd mobile-audio
bash scripts/fetch-libs.sh          # downloads sherpa-onnx arm64 .so into app/src/main/jniLibs
./gradlew :app:assembleDebug        # -> app/build/outputs/apk/debug/app-debug.apk
```
Needs JDK 17 + Android SDK (platform 34, build-tools 34). CI (`.github/workflows/android.yml`)
does this on every push and publishes the APK to the `mobile-audio-latest` release.

## Known limitations (v0.1)
- **Capture is per-app**: works for podcast apps, browsers (hkanime), YouTube; DRM-protected apps
  (some music services) opt out of capture → silence.
- SenseVoice is **non-streaming**: captions appear per utterance (about 1–2 s behind), not word-by-word.
- OpenCC `s2t` handles most chars; a few HK-specific colloquial glyphs may differ.
- Tap-dictionary needs the caption word to match a dict entry (post-OpenCC); rare misses possible.
- Untested edge cases (rotation, long sessions) — this is a first end-to-end build.
