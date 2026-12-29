# browser-dictionary

A Chrome extension: hover any Chinese word on any page and get **jyutping** (or tone-marked pinyin)
plus the English definition. Install once per Chrome profile and it is on everywhere, permanently —
no pasting, no bookmarklet.

This is the Zhongwen replacement. Zhongwen is Mandarin-pinyin only, is still Manifest V2, and does
not work inside VSCode webviews (see [Why Zhongwen dies in VSCode](#why-zhongwen-dies-in-vscode)).

Part of **[subtitle-everything](../README.md)**. It reads the same public `canto-dict` blob as the
four other surfaces, so a rebuild of [`build_dict.py`](../hkanime-w-cantocaption/build_dict.py)
updates all five at once.

## Install (once, per Chrome profile)

Chrome runs on your Mac; this repo lives on the workstation. So clone it locally first.

1. On the **Mac**: `git clone https://github.com/WandLZhang/subtitle-everything.git`
   (already cloned → `git pull`). Put it somewhere permanent — **if you move or delete the folder,
   the extension breaks**, because Chrome loads it from disk on every startup.
2. `chrome://extensions` → turn on **Developer mode** (top right).
3. **Load unpacked** → select the `browser-dictionary/` folder.
4. Pin it: puzzle-piece icon in the toolbar → pin **browser-dictionary**.
5. **Disable Zhongwen**, or every ordinary page gets two popups fighting each other.

That survives quits, restarts, and Chrome updates. It does **not** sync to another machine — repeat
the steps there, or see [Making it sync](#making-it-sync).

## Use

| | |
|---|---|
| **Hover** a Chinese word | popup with reading + up to 5 definitions + **+ Convo · Canto/Mando** button |
| **`r`** | switch jyutping ⇄ pinyin and Cantonese ⇄ Mandarin save target (ignored while typing) |
| **`e`** (or click **+ Convo**) | save the hovered word + its original sentence + URL to `chinese-convo-live` for immediate practice |
| **`a` / `s` / `d`** (on YouTube) | jump to the previous (`a`), repeat current (`s`), or next (`d`) subtitle line |
| **Click** a hovered word | pin the popup open so you can click **+ Convo** (click outside or press `Esc` to close) |
| **YouTube auto subtitles** | automatically overlays Chinese + Gemini English subtitles on Chinese YouTube videos (no DevTools pasting); configure Gemini key and Convo Live endpoint/token in the toolbar popup |
| **Toolbar button** | toggle dictionary / YouTube subtitles, set keys in local storage, and run frame diagnosis |

Readings are coloured by tone. Jyutping keeps its **digits** — that is jyutping's standard notation,
it has no diacritic convention, and Cantonese's six tones do not map onto the four pinyin marks.
Pinyin gets real marks: `ni3 hao3` renders as `nǐ hǎo`.

The dictionary (143k headwords, traditional and simplified both keyed) is fetched from public GCS by
the **service worker** on your first Chinese hover, never on page load, and is HTTP-cached for 24h.
Each hover ships back only the matched word and its per-character entries — see
[the CSP trap](#the-csp-trap-why-it-worked-on-wikipedia-and-not-in-vscode) for why it has to work
that way.

### When a word has no jyutping

About 14% of headwords carry pinyin but no jyutping. The popup never passes a Mandarin reading off as
Cantonese. It tries, in order:

1. the word's own jyutping;
2. **composed per character** — 佛 `fat6` + 珠 `zyu1` → `fat6 zyu1`, marked `(per character)`;
3. the pinyin, marked **`(pinyin — no jyutping)`** and rendered with tone marks so it reads as pinyin.

This was the 曱甴 bug: it used to print `yue1 zha2` tone-coloured and call it jyutping. Ported from
`mobile-audio`'s [`Dict.kt`](../mobile-audio/app/src/main/java/com/k2fsa/sherpa/onnx/Dict.kt), which
hit it first.

## Why Zhongwen dies in VSCode

Worth recording, because nothing about it is guessable and it costs an hour to rediscover.

A Cloud Workstation serves code-oss over HTTPS, so the IDE is a normal Chrome tab and Zhongwen's
`<all_urls>` + `all_frames: true` content script does reach it. The problem is how VSCode builds a
webview, in `out/vs/workbench/contrib/webview/browser/pre/index.html`:

```js
// We should just be able to use srcdoc, but I wasn't
// seeing the service worker applying properly.
// Fake load an empty on the correct origin and then write real html into it
newFrame.src = `./fake.html?${fakeUrlParams}`;
...
contentDocument.open();
contentDocument.write(newDocument);   // <- every listener on this document dies here
contentDocument.close();
```

Chrome injects content scripts into `fake.html` when it loads. `document.open()` then unregisters
every event listener on that Document, and Chrome does **not** re-inject, because no new navigation
committed. So Zhongwen attaches and is wiped microseconds later. Every webview is affected: the
Claude Code panel, markdown preview, notebook renderers.

`content.js` works around it from the outside. The webview **host** frame is never rewritten, and the
inner frame is same-origin (`./fake.html`, and the sandbox keeps `allow-same-origin`), so the host
frame can reach `iframe.contentDocument` and attach *after* the write. A 500ms poll, not a
MutationObserver — it re-attaches after every rewrite, including the ones VSCode does when a panel
reloads, with no lifecycle reasoning to get wrong.

### The trap inside the workaround

Worth its own note, because the first version of this extension had the bridge and still did not
work. `attach()` guarded against double-binding with a flag on the **document**:

```js
if (!doc || doc.__browserDict) return;      // wrong
doc.__browserDict = true;
```

`document.open()` unregisters every listener but **reuses the Document object**. So the flag outlived
the one event it existed to detect: the content script Chrome injected into `fake.html` set it, the
rewrite killed that script's listeners, and the poll then saw the flag and skipped the frame forever.

The guard now hangs off `document.body`. A rewrite always builds a fresh body, which makes the
rewrite self-evident and the re-attach automatic:

```js
const body = doc.body;
if (!body || body.__browserDict) return;    // right
body.__browserDict = true;
```

`dict-core.test.js` models both halves of `document.open()` — listeners dropped, body replaced,
Document reused — and asserts that `attach()` re-arms. It fails against the old guard.

## The CSP trap: why it worked on Wikipedia and not in VSCode

Fixing the bridge still was not enough, and the second cause is worth knowing on its own, because it
fails **silently** — no popup, no console error in the frame you are looking at.

In MV3, a content script's `fetch()` is subject to the **host page's** CSP, not the extension's. Your
`host_permissions` do not exempt it. And a VSCode webview writes its document with:

```
Content-Security-Policy: default-src 'none'; script-src 'sha256-…' 'self'; frame-src 'self'; style-src 'unsafe-inline';
```

There is no `connect-src`, so it inherits `default-src 'none'` — **every** network request from that
document is refused. The bridge was attaching, the hover was firing, and the dictionary fetch was
being dropped on the floor. Wikipedia has no such restriction, which is exactly why it worked there.

So the fetch lives in the service worker, which has no host page and therefore no page CSP.
`content.js` sends `{type: 'bd-lookup', text}`; `background.js` answers with the matched word, its
entries, and the per-character entries `readingFor()` needs to compose a missing reading. Only one
copy of the 16 MB dictionary exists, in the worker, rather than one per frame.

The general lesson: **in MV3 a content script cannot be relied on to reach the network at all.**
Proxy through the worker by default. See
[Improve extension security](https://developer.chrome.com/docs/extensions/develop/migrate/improve-security)
and [Manifest V3 explained](https://extension.js.org/docs/concepts/manifest-v3).

## What it cannot do

**VSCode webviews on a managed Chrome profile.** This is the big one, and no code change fixes it.
Chrome's enterprise `ExtensionSettings` policy has a `runtime_blocked_hosts` list; a host on it cannot
be scripted by **any** extension, and Chrome enforces that before a single line of extension code
runs. A corp-managed profile that blocks `*.googleusercontent.com` therefore blocks every VSCode
webview, because that is the origin they are served from:

```
injection refused: This page cannot be scripted due to an ExtensionsSettings policy.
  — https://<uuid>.cloudworkstations.googleusercontent.com/code-oss/...
```

The toolbar popup reports this as *blocked by Chrome admin policy*. Confirm it at `chrome://policy` →
filter `ExtensionSettings`. The only remedy is an administrator adding the host to
`runtime_allowed_hosts`; the policy exists precisely to keep extensions off sensitive origins, so
expect that to be declined. For the affected surfaces the realistic answer is an OS-level lookup
(macOS Dictionary, PopClip) rather than a browser extension.

What still works on such a profile: **every ordinary website**, and the **VSCode editor itself**,
because the workbench top frame is served from the workstation host, not googleusercontent.

**The integrated terminal.** code-oss loads `@xterm/addon-webgl`, so glyphs are painted to a canvas.
There are no text nodes to hover and no DOM dictionary can ever read it. Only screen OCR would, which
is a different tool.

## Plan: reaching the blocked webviews

The webview is ordinary HTML that this extension already handles — `e2e.test.js` proves it against a
faithful replica of one. Nothing is wrong with the code. The only question is where it is *allowed*
to run, so the plan is to move it, not to rewrite it.

### Step 0 — the gate

`chrome://policy` → filter `ExtensionSettings` → read the **Scope** column and the
`runtime_blocked_hosts` patterns. Enterprise policy attaches either to the machine or to the
signed-in browser profile, and nothing downstream is decidable until that is known.

### Outcome on this machine

`ExtensionSettings` is **Cloud / Machine / Mandatory**. Machine scope applies to every Chrome profile
on the device, so a second profile changes nothing.

Switching to a browser the policy does not cover would defeat the control rather than satisfy it.
That is a deliberate corporate security setting on a managed device, and routing around it is not a
solution this repo will document, however harmless the payload. The two remaining routes are below.

### Route 1 — ask for the exemption the policy points at

The policy carries `blocked_install_message` directing to an internal process. The precise, minimal
ask is not "unblock googleusercontent.com for everything" but a **per-extension** entry:
`ExtensionSettings` accepts config keyed by extension ID, so the request is a `runtime_allowed_hosts`
of `*://*.cloudworkstations.googleusercontent.com` scoped to this extension alone.

That requires a **stable extension ID**, which an unpacked extension does not have by default. Pin one
by generating a key pair and adding the public key as `"key"` in `manifest.json`, or by publishing
Unlisted to the Chrome Web Store and using the assigned ID.

### Route 2 — an OS-level lookup, which no browser policy governs

A custom macOS dictionary (Dictionary Development Kit) or a PopClip extension built from the same
CC-CEDICT + CC-Canto data. This is a person selecting a word and consulting a dictionary, not an
extension reading a page, so the policy is not implicated. It reaches the Claude Code panel, and also
native apps, PDFs and Preview.

Trade-off: select-and-hotkey instead of hover, and a real build — converting the entries to Apple's
dictionary XML and packaging the bundle.

### Verification

The toolbar popup is the acceptance test: the `*.googleusercontent.com` frames must read `attached`
rather than `blocked by Chrome admin policy`. Then hover 佛珠 in the panel.

### Deliberately excluded

An OS-level macOS dictionary, a DevTools snippet, and terminal support were all considered and
dropped. Each solves a surface outside the one this is for.

## Making it sync

Load-unpacked is per-machine and depends on the folder staying put. For an install that syncs across
Chrome profiles and auto-updates, publish it to the Chrome Web Store as **Unlisted** (one-time $5
developer fee): zip the folder, upload, set visibility to Unlisted, install from your own link.
Unlisted means it does not appear in search and only someone with the link can install it.

## Files

| File | |
|---|---|
| `manifest.json` | MV3. `<all_urls>`, `all_frames`, plus `storage.googleapis.com` for the dictionary |
| `dict-core.js` | the engine — segmentation, tone marks, reading fallback, popup. Also a Node module |
| `content.js` | per-frame wiring + the VSCode webview bridge |
| `background.js` | the toolbar on/off button |
| `popup.html` / `popup.js` | toolbar popup: on/off, reading, and a self-diagnosis |
| `dict-core.test.js` | pure logic — `node dict-core.test.js` |
| `e2e.test.js` | drives a real Chrome against a fake VSCode webview — see below |

`dict-core.js` builds the popup from DOM nodes rather than `innerHTML`, because pages with a Trusted
Types policy — YouTube, and VSCode webviews — reject `innerHTML` outright and the popup dies silently.

## Testing

Both failures above were invisible to unit tests: the code was correct in isolation and wrong in a
browser. `e2e.test.js` loads the real extension into a real Chrome and rebuilds the webview structure
that broke it — a cross-origin host frame, an inner frame filled by `document.open()/write()`, and the
verbatim `default-src 'none'` CSP — then hovers a word and asserts the popup renders.

```sh
node dict-core.test.js                    # pure logic, no browser

mkdir -p /tmp/bdtest && cd /tmp/bdtest && npm init -y && npm i puppeteer-core
NODE_PATH=/tmp/bdtest/node_modules node /path/to/browser-dictionary/e2e.test.js
```

It finds Chrome automatically on macOS and Linux; override with `BD_CHROME=/path/to/chrome`. One
check is a deliberate **control**: it fetches the dictionary from inside the restricted frame and
asserts the CSP refuses it, so the service-worker proxy stays justified rather than cargo cult.

## Reading the diagnosis

Click the toolbar icon. The frame list is the useful part, one line per frame of the current tab:

| Line | Meaning |
|---|---|
| `attached` | the hover popup is live in that frame |
| `engine present, not attached` | the content script loaded but `attach()` did not bind — a bridge bug |
| `no content script` | Chrome did not inject there at all |
| `injection refused: …` | Chrome actively refused, with its reason |

Frames are enumerated with `chrome.webNavigation.getAllFrames`, deliberately **not** with
`executeScript`'s `allFrames`. `allFrames` only returns frames it managed to inject into, so an
unreachable frame disappears from the results instead of being reported — which is how an early
version of this panel claimed "1 of 1 frame(s) attached" on a tab full of webviews. A frame that
cannot be reached is the most useful thing this panel can say, so it must be impossible to omit.

## Known data quirk

曱甴 (cockroach) has no jyutping of its own, so the reading is composed per character — and CC-Canto
records 曱 as `zaat6` and 甴 as `gaat6`, which is the reverse of the conventional word reading
*gaat6 zaat6*. The popup therefore shows `zaat6 gaat6 (per character)`. The composition is faithful to
the source; the source has the two characters swapped. Fixing it means a word-level entry in
[`build_dict.py`](../hkanime-w-cantocaption/build_dict.py) and republishing the shared blob, which
affects all five surfaces, so it is recorded rather than patched here.

## Credit

Dictionary data is CC-BY-SA: **CC-CEDICT** (MDBG) and **CC-Canto** (© Pleco Software). Built and
published by [`build_dict.py`](../hkanime-w-cantocaption/build_dict.py).
