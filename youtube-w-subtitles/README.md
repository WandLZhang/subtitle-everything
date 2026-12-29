# youtube-w-subtitles

Render a YouTube video's **original Cantonese caption track** in our own overlay — with a
**hover dictionary** (tone-coloured jyutping + English) and an optional **Gemini English line** —
100% client-side, no extension. Works on auto-generated (ASR) and manual tracks alike.

Part of **[subtitle-everything](../README.md)**. Unlike
[`hkanime-w-cantocaption/`](../hkanime-w-cantocaption/) and
[`disneyplus-w-cantocaption/`](../disneyplus-w-cantocaption/), no external `.srt` is needed and
**no timing work is needed** — the cues come from YouTube itself.

## A channel that works well with this

**[Let's Go Eat with Brian](https://www.youtube.com/@LetsGoEatwithBrian)** — Hong Kong food channel,
81.7K subscribers, spoken 粵語. Its caption track is **manual `zh-HK`, not ASR**, which means neither
of the two problems below applies: no mis-heard words, and no overlapping cues to trim. Unscripted
conversation, so the register is closer to how people actually speak than a dubbed track is.

Any channel with a manual `zh-HK` track will behave the same way. To check before you commit to a
series, open a video and look for `"captionTracks"` in the page source — `kind: "asr"` means
auto-generated, and its absence means a human wrote them.

## Use
1. Open the video (CC can be off — the script toggles it on to capture the caption URL, then off again).
2. Open [`script.js`](script.js), optionally set **`KEY`**, copy the whole file.
3. Console (**⌘⌥J** / F12) → paste → Return.
4. Hover any blue word → reading + definition. Press **`r`** → pinyin with tone marks (`jiàn dié`). Yellow line = English.

## How it works, and the four things that bite

**1 · Captions sit behind a signed URL.** YouTube requires a session `pot` token on
`/api/timedtext`; a hand-built URL returns `200 OK` with an empty body. So the script
monkey-patches `fetch` and `XMLHttpRequest.open`, waits for the player to request its own
caption track, and reuses that fully-signed URL. Dropping `&tlang` from it yields the
**untranslated** original track. The URL must carry this video's `v` — YouTube doesn't reload
between videos, so a URL caught on the last one would load the wrong captions.

**2 · The player requests the track it shows, and that's often English.** On a video with both a
Cantonese and an English track, an English UI picks English, so the caught URL is the English one.
The signature covers only `ip,ipbits,expire,v,ei,caps,opi,exp,xoaf` (the `sparams` list), which
leaves `lang`, `kind`, `name` and `tlang` free to change. The script reads the track list from
`player.getPlayerResponse()`, sets `lang` to the Cantonese track, and logs what share of the cues
contain Chinese. Checked on an InspirLang video with `yue-HK` and `en-US`: the English URL
rewritten this way equals the page's own Cantonese URL, parameter for parameter.

**3 · ASR cues overlap.** Auto-generated tracks emit cues whose `dDurationMs` runs past the next
cue's start (plus rolling-window duplicates flagged `aAppend`). Naively picking the first
matching cue means an old line stays "active" and the overlay **falls progressively behind the
speech** while YouTube's own captions keep up. Fix: drop `aAppend` events, trim each cue to end
where the next begins, and binary-search for the **latest** cue at or before now.

**4 · YouTube enforces Trusted Types.** Any `innerHTML` assignment throws
`This document requires 'TrustedHTML' assignment` and the popup silently dies. The dictionary
popup is therefore built from DOM nodes (`createElement` / `textContent`) only.

## Why not let YouTube translate?
It can (`&tlang=en` isn't part of the signed parameter list, so you can append it freely), and
earlier versions did. But YouTube's MT on **colloquial Cantonese** is weak — hence the switch to
the original 口語 text plus Gemini for the English line, which handles 口語 and ASR slips far better.

## Mandarin: [`script-mandarin.js`](script-mandarin.js)
For Mandarin shows (時光代理人 / Link Click, etc.), use `script-mandarin.js` instead. Two changes:
- It **keeps the track selected in the player** rather than stripping `&tlang`. On a Cantonese
  video the track you want is the original and `tlang` is YouTube's MT; on a licensed Mandarin
  show the Chinese (Simplified) track in the CC menu already *is* the one you want.
- **Pinyin is the default** and renders as tone marks (`nǐ hǎo`), not digits. Press `r` for jyutping.

It also handles **purchased / rented titles** (Crunchyroll and friends sell episodes through
YouTube). Those don't expose `captionTracks` in the page source, so you can't pre-check a video the
way you can a free one — but the player still fetches the track, and the hook catches it. If the
console reports no URL captured, set Subtitles/CC → Off → the Chinese track, then re-run.

## When no caption URL is captured (or unified Cantonese + Mandarin): [`script-rendered.js`](script-rendered.js)
`script-rendered.js` is the unified script for both Cantonese and Mandarin YouTube videos — free videos (manual or ASR) AND purchased/rented titles (Crunchyroll on YouTube). Save it once as a Chrome DevTools Snippet (**Sources → Snippets → New snippet**, then run on any video with **⌘⌥I → ⌘P → `!yt` → Return**) so you never copy-paste per episode.

- **Auto-detects language:** picks `yue` / `zh-HK` (Cantonese, jyutping default) or `zh*` (Mandarin, pinyin default) automatically; press `r` to switch both the reading and the Convo Live target language.
- **Subtitle navigation hotkeys:** press **`a`** (previous subtitle), **`s`** (repeat current subtitle), or **`d`** (next subtitle) to jump the video directly to that subtitle's timestamp (full track preloads enable forward skip; live-mirror fallback supports back/repeat on lines already shown).
- **Saves words to `chinese-convo-live`:** set `CONVO_URL` and `CONVO_TOKEN` (or store `yt-convo-url` and `yt-convo-token` in `localStorage`), hover any Chinese word, and press **`e`** or click **+ Convo · Canto / Mando** inside the tooltip to save the word, original subtitle sentence, English translation, and video link for immediate practice.

**First it tries to fetch the Chinese track and pre-translate the whole episode**, same as `script.js`. The difference is how it gets the URL: the scripts above wait for the player to request one, which never happens if the track loaded before you ran it. This one borrows it — flips the caption track off and back on through the player API, which forces a fresh request. Both lines then render off one cue list, in sync.

**If no track can be fetched**, it falls back to mirroring the captions YouTube draws and
translating one line at a time. That always works, but it can't start until the line is on screen,
so the English lands a few hundred ms late.

**It mirrors the text into our own overlay** rather than hovering YouTube's caption elements.
Pointing at those wakes the control bar, which pushes the caption up from under the cursor.
YouTube's own line is then hidden so only one shows; `ytNative(true)` puts it back.

**The English line** comes from YouTube's own English track when it can. That track is written by a
person and arrives with its timings, so it shows up with the Chinese and costs nothing. On startup
the script flips the player to the English track for a second, catches the request, and flips back
— you don't have to touch the menu. The mirror pauses during the flip. Re-run it with
`ytGrabEnglish()`. It only works if the player fetches captions over `/api/timedtext`.

Captured URLs are filtered by the current video id. YouTube is a single-page app, so moving to the
next episode leaves the previous episode's caption URLs in the resource-timing buffer and in
`window.YT_TRACKS` — without the check the script happily loads the wrong episode's English. If a
borrowed track still reads wrong, `ytUseGemini()` drops it.

Without it, Gemini translates one line at a time. That always works, but it can't start until the
Chinese line is on screen, so the English lands a few hundred ms late. Lines are cached, so a repeat
is free. The console says which source is live.

## Notes
- **Never commit a real API key** — the file ships `YOUR_GEMINI_API_KEY`.
- Quality is bounded by the source: an auto-generated track on noisy audio will have real errors,
  and no dictionary or LLM can recover a mis-heard word.
- Dictionary is the shared public `canto-dict` blob; builder lives in
  [`../hkanime-w-cantocaption/build_dict.py`](../hkanime-w-cantocaption/build_dict.py).
- Works for any language YouTube captions — but the popup dictionary is Cantonese/Mandarin only.
