// browser-dictionary — YouTube ISOLATED-world subtitle overlay.
// Automatically detects Chinese YouTube captions (Cantonese yue/zh-HK or Mandarin zh*), fetches the
// signed timedtext track via youtube-bridge.js (falling back to mirroring rendered captions for
// purchased/Crunchyroll videos), translates via background.js (Gemini), supports LangPal-style
// subtitle skip hotkeys (`a` prev, `s` repeat, `d` next), and tags each rendered line with
// `data-bd-sentence` / `data-bd-translation` / `data-bd-lang` so dict-core.js can save it to
// chinese-convo-live with one click or the `e` hotkey.
(function () {
  'use strict';

  const YT_ON_KEY = 'browser-dict-yt-enabled';
  const ON_KEY = 'browser-dict-enabled';
  const MODE_KEY = 'canto-dict-reading';
  const BATCH = 50;
  const CONC = 4;
  const CAP_SEL = '.ytp-caption-segment';
  const FONT = '"Chiron Hei HK","PingFang SC","PingFang HK","Noto Sans SC","Noto Sans HK",system-ui';

  // ---------------------------------- pure helpers (Node-tested) ----------------------------------

  function detectTrackLanguage(langCode) {
    const lc = String(langCode || '').toLowerCase();
    if (lc.startsWith('yue') || lc === 'zh-hk' || lc.startsWith('zh-hk')) {
      return { language: 'cantonese', reading: 'jy', promptLang: 'Hong Kong colloquial Cantonese' };
    }
    return { language: 'mandarin', reading: 'py', promptLang: 'Mandarin Chinese' };
  }

  function pickChineseTrack(tracks) {
    const list = Array.isArray(tracks) ? tracks : [];
    const lc = t => String((t && t.languageCode) || '').toLowerCase();
    return (
      list.find(t => lc(t).startsWith('yue')) ||
      list.find(t => lc(t) === 'zh-hk') ||
      list.find(t => lc(t).startsWith('zh')) ||
      null
    );
  }

  function parseJson3(data) {
    const out = [];
    for (const ev of (data && data.events) || []) {
      if (!ev.segs || ev.aAppend) continue;
      const text = ev.segs.map(s => s.utf8 || '').join('').split('\n').join(' ').trim();
      if (text) out.push({ start: ev.tStartMs, end: ev.tStartMs + (ev.dDurationMs || 2000), text, en: '' });
    }
    out.sort((a, b) => a.start - b.start);
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i].end > out[i + 1].start) out[i].end = out[i + 1].start - 1;
    }
    return out;
  }

  function findCueAt(cues, ms) {
    let lo = 0, hi = cues.length - 1, best = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (cues[m].start <= ms) { best = m; lo = m + 1; }
      else hi = m - 1;
    }
    if (best < 0) return null;
    const c = cues[best];
    return ms <= c.end + 400 ? c : null;
  }

  function stepCue(list, ms, dir) {
    if (!Array.isArray(list) || !list.length) return null;
    let lo = 0, hi = list.length - 1, idx = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (list[m].start <= ms + 50) { idx = m; lo = m + 1; }
      else hi = m - 1;
    }
    if (idx < 0) return dir < 0 ? null : list[0];
    if (dir > 0) return idx + 1 < list.length ? list[idx + 1] : null;
    if (dir === 0) return list[idx];
    const end = typeof list[idx].end === 'number' ? list[idx].end : Infinity;
    if (ms > end + 400) return list[idx];
    return list[Math.max(0, idx - 1)];
  }

  const EXPORTS = { detectTrackLanguage, pickChineseTrack, parseJson3, findCueAt, stepCue };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EXPORTS;
    return;
  }

  // ---------------------------------- browser runtime ----------------------------------
  if (typeof window === 'undefined' || typeof chrome === 'undefined' || !chrome.storage) return;

  let enabled = true;
  let ytEnabled = true;
  let currentMode = 'jy';
  let activeVid = '';
  let activeGen = 0;
  let renderTimer = null;
  let keyCleanup = null;
  let reqSeq = 0;
  const pendingBridge = new Map();

  window.addEventListener('message', ev => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'bd-yt-bridge') return;
    const d = ev.data;
    if (d.requestId && pendingBridge.has(d.requestId)) {
      const resolve = pendingBridge.get(d.requestId);
      pendingBridge.delete(d.requestId);
      resolve(d);
    }
  });

  function askBridge(type, payload, timeoutMs = 8000) {
    const requestId = ++reqSeq;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingBridge.delete(requestId);
        resolve(null);
      }, timeoutMs);
      pendingBridge.set(requestId, data => {
        clearTimeout(timer);
        resolve(data);
      });
      window.postMessage(Object.assign({ source: 'bd-yt-overlay', type, requestId }, payload), '*');
    });
  }

  function sendWorker(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, r => {
          if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
          resolve(r || { ok: false, error: 'no reply' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function isCJKChar(ch) {
    if (typeof BrowserDict !== 'undefined' && BrowserDict.isCJK) return BrowserDict.isCJK(ch);
    if (!ch) return false;
    const c = ch.codePointAt(0);
    return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff);
  }

  function hasChinese(str) {
    for (const ch of String(str || '')) if (isCJKChar(ch)) return true;
    return false;
  }

  function setNativeCaptionsVisible(show) {
    for (const el of document.querySelectorAll('.ytp-caption-window-container')) {
      el.style.opacity = show ? '1' : '0';
      el.style.pointerEvents = 'none';
    }
  }

  function teardown() {
    clearInterval(renderTimer);
    renderTimer = null;
    if (keyCleanup) { try { keyCleanup(); } catch (e) {} keyCleanup = null; }
    document.getElementById('bd-yt-overlay')?.remove();
    setNativeCaptionsVisible(true);
  }

  function bindNavKeys(getList, video, onJump) {
    if (keyCleanup) { try { keyCleanup(); } catch (e) {} keyCleanup = null; }
    const onKey = ev => {
      if (!enabled || !ytEnabled) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      const t = ev.target, tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
      const k = String(ev.key || '').toLowerCase();
      if (k !== 'a' && k !== 's' && k !== 'd') return;
      const list = getList();
      const dir = k === 'a' ? -1 : k === 's' ? 0 : 1;
      const target = stepCue(list, video.currentTime * 1000, dir);
      ev.preventDefault();
      ev.stopPropagation();
      if (!target) return;
      video.currentTime = target.start / 1000;
      if (onJump) onJump(target);
    };
    document.addEventListener('keydown', onKey, true);
    keyCleanup = () => document.removeEventListener('keydown', onKey, true);
  }

  function mountOverlay(player) {
    document.getElementById('bd-yt-overlay')?.remove();
    const box = document.createElement('div');
    box.id = 'bd-yt-overlay';
    box.style.cssText = 'position:absolute;left:50%;bottom:12%;transform:translateX(-50%);z-index:1000;max-width:90%;text-align:center;pointer-events:auto;font-family:' + FONT;

    const mk = (color, size) => {
      const d = document.createElement('div');
      d.style.cssText = 'display:inline-block;margin:2px;padding:4px 14px;background:rgba(12,14,18,.82);border:0;border-radius:9px;box-shadow:0 4px 16px rgba(0,0,0,.38);color:' + color + ';font-size:' + size + 'px;text-shadow:0 1px 3px rgba(0,0,0,.8)';
      return d;
    };
    const zhEl = mk('#7fd7ff', 27);
    const enEl = mk('#ffd479', 19);
    const r1 = document.createElement('div'); r1.appendChild(zhEl);
    const r2 = document.createElement('div'); r2.appendChild(enEl);
    box.append(r1, r2);

    // Stop clicks on subtitles from toggling YouTube play/pause so clicking a word pins the tooltip.
    box.addEventListener('click', e => { e.stopPropagation(); });
    box.addEventListener('dblclick', e => { e.stopPropagation(); });

    const grip = document.createElement('div');
    grip.textContent = '⠿ drag';
    grip.title = 'drag to move subtitles';
    grip.style.cssText = 'position:absolute;left:50%;top:-22px;transform:translateX(-50%);padding:1px 10px;border:0;border-radius:8px 8px 0 0;background:rgba(12,14,18,.68);color:#c9ccd1;font-size:12px;line-height:20px;cursor:move;user-select:none;touch-action:none;opacity:.55';
    box.appendChild(grip);
    grip.onmouseenter = () => { grip.style.opacity = '1'; };
    grip.onmouseleave = () => { grip.style.opacity = '.55'; };
    for (const t of ['mousedown', 'click', 'dblclick']) {
      grip.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); });
    }
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId);
      const p = player.getBoundingClientRect(), r = box.getBoundingClientRect();
      const x0 = r.left + r.width / 2 - p.left, b0 = p.bottom - r.bottom, sx = e.clientX, sy = e.clientY;
      const move = ev => {
        const cx = Math.min(p.width - r.width / 2, Math.max(r.width / 2, x0 + ev.clientX - sx));
        const b = Math.min(p.height - r.height - 22, Math.max(0, b0 - (ev.clientY - sy)));
        box.style.left = (cx / p.width * 100).toFixed(2) + '%';
        box.style.bottom = (b / p.height * 100).toFixed(2) + '%';
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });

    player.appendChild(box);
    return { box, zhEl, enEl, r1, r2 };
  }

  async function fetchTrackCues(url, pick) {
    try {
      const u = new URL(url);
      u.searchParams.delete('tlang');
      u.searchParams.delete('name');
      u.searchParams.set('fmt', 'json3');
      if (pick && pick.languageCode) {
        u.searchParams.set('lang', pick.languageCode);
        if (pick.kind) u.searchParams.set('kind', pick.kind);
        else u.searchParams.delete('kind');
      }
      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort(), 10000);
      try {
        const r = await fetch(u.toString(), { signal: ac.signal });
        const body = await r.text();
        if (!body) return [];
        return parseJson3(JSON.parse(body));
      } finally {
        clearTimeout(tm);
      }
    } catch (e) {
      console.warn('[bd-yt] timedtext fetch failed:', e);
      return [];
    }
  }

  function nativeCaptionText() {
    return [...document.querySelectorAll(CAP_SEL)]
      .map(s => s.textContent || '')
      .join(' ')
      .split('\n')
      .join(' ')
      .trim();
  }

  async function initForVideo(vid) {
    const gen = ++activeGen;
    teardown();
    if (!enabled || !ytEnabled || !vid) return;

    // Wait briefly for YouTube SPA to render #movie_player and <video>
    let player = null, video = null;
    for (let i = 0; i < 20; i++) {
      if (gen !== activeGen) return;
      player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
      video = document.querySelector('video.html5-main-video') || document.querySelector('video');
      if (player && video) break;
      await new Promise(r => setTimeout(r, 250));
    }
    if (gen !== activeGen || !player || !video) return;

    const probe = await askBridge('probe', { videoId: vid });
    if (gen !== activeGen) return;

    const allTracks = []
      .concat((probe && probe.captionTracks) || [])
      .concat((probe && probe.optionTracks) || []);
    const pick = pickChineseTrack(allTracks);

    let cues = [];
    let meta = pick ? detectTrackLanguage(pick.languageCode) : { language: 'mandarin', reading: 'py', promptLang: 'Mandarin Chinese' };
    let isAsr = !!(pick && pick.kind === 'asr');

    if (pick) {
      // Sync extension reading mode to the show's language automatically
      try { chrome.storage.local.set({ [MODE_KEY]: meta.reading }); } catch (e) {}

      let hitUrl = null;
      const seenUrls = (probe && probe.seenUrls) || {};
      const lcPick = pick.languageCode.toLowerCase();
      for (const [k, u] of Object.entries(seenUrls)) {
        if (k.toLowerCase() === lcPick || k.toLowerCase().startsWith(lcPick)) { hitUrl = u; break; }
      }
      if (hitUrl) cues = await fetchTrackCues(hitUrl, pick);
      if (gen !== activeGen) return;

      if (!cues.length) {
        const borrowed = await askBridge('borrow', { videoId: vid, langCode: pick.languageCode }, 12000);
        if (gen !== activeGen) return;
        if (borrowed && borrowed.hit && borrowed.hit.url) {
          cues = await fetchTrackCues(borrowed.hit.url, pick);
        }
      }
      if (gen !== activeGen) return;
    }

    if (cues.length) {
      const ui = mountOverlay(player);
      setNativeCaptionsVisible(false);

      const paintCue = c => {
        const zhText = c ? c.text : '';
        const enText = c ? (c.en || '') : '';
        const liveLang = currentMode === 'jy' ? 'cantonese' : 'mandarin';
        ui.zhEl.textContent = zhText;
        ui.enEl.textContent = enText;
        ui.zhEl.setAttribute('data-bd-sentence', zhText);
        ui.zhEl.setAttribute('data-bd-translation', enText);
        ui.zhEl.setAttribute('data-bd-lang', liveLang);
        ui.r1.style.visibility = zhText ? 'visible' : 'hidden';
        ui.r2.style.visibility = enText ? 'visible' : 'hidden';
      };

      bindNavKeys(() => cues, video, paintCue);

      renderTimer = setInterval(() => {
        if (gen !== activeGen || !enabled || !ytEnabled) { teardown(); return; }
        paintCue(findCueAt(cues, video.currentTime * 1000));
      }, 100);

      // Batch-translate cues via background.js (keeps Gemini key in service worker)
      const starts = [];
      for (let i = 0; i < cues.length; i += BATCH) starts.push(i);
      for (let k = 0; k < starts.length; k += CONC) {
        if (gen !== activeGen) return;
        await Promise.all(starts.slice(k, k + CONC).map(async s => {
          const slice = cues.slice(s, s + BATCH).map(c => c.text);
          const res = await sendWorker({
            type: 'bd-translate-batch',
            texts: slice,
            promptLang: meta.promptLang,
            isAsr,
          });
          if (gen !== activeGen || !res || !res.ok || !Array.isArray(res.translations)) return;
          res.translations.forEach((t, j) => { if (cues[s + j]) cues[s + j].en = t || ''; });
        }));
      }
      return;
    }

    // Fallback: purchased / Crunchyroll episodes where captionTracks is hidden in page source.
    // Stay silent until Chinese text actually appears in YouTube's rendered captions.
    let ui = null;
    let shownZh = '';
    let seq = 0;
    const liveCache = new Map();
    const seenLines = [];
    bindNavKeys(() => seenLines, video, null);
    renderTimer = setInterval(() => {
      if (gen !== activeGen || !enabled || !ytEnabled) { teardown(); return; }
      const text = nativeCaptionText();
      if (!ui) {
        if (!text || !hasChinese(text)) return;
        ui = mountOverlay(player);
      }
      const fbLang = currentMode === 'jy' ? 'cantonese' : 'mandarin';
      const fbPrompt = fbLang === 'cantonese' ? 'Hong Kong colloquial Cantonese' : 'Mandarin Chinese';
      setNativeCaptionsVisible(false);
      if (text !== shownZh) {
        const nowMs = video.currentTime * 1000;
        const prev = seenLines.length ? seenLines[seenLines.length - 1] : null;
        if (prev && prev.end === Infinity) prev.end = Math.max(prev.start, nowMs - 1);
        shownZh = text;
        if (text) {
          const dup = seenLines.find(x => x.text === text && Math.abs(x.start - nowMs) < 1500);
          if (!dup) {
            seenLines.push({ start: nowMs, end: Infinity, text });
            seenLines.sort((a, b) => a.start - b.start);
          }
        }
        ui.zhEl.textContent = text;
        ui.zhEl.setAttribute('data-bd-sentence', text);
        ui.zhEl.setAttribute('data-bd-lang', fbLang);
        if (!text) {
          ui.enEl.textContent = '';
          ui.zhEl.setAttribute('data-bd-translation', '');
        } else if (liveCache.has(text)) {
          const cached = liveCache.get(text);
          ui.enEl.textContent = cached;
          ui.zhEl.setAttribute('data-bd-translation', cached);
        } else {
          ui.enEl.textContent = '';
          ui.zhEl.setAttribute('data-bd-translation', '');
          const mine = ++seq;
          sendWorker({ type: 'bd-translate-one', text, promptLang: fbPrompt }).then(res => {
            if (gen !== activeGen || !res || !res.ok) return;
            const out = res.translation || '';
            liveCache.set(text, out);
            if (mine === seq && ui) {
              ui.enEl.textContent = out;
              ui.zhEl.setAttribute('data-bd-translation', out);
            }
          });
        }
      } else if (ui) {
        ui.zhEl.setAttribute('data-bd-lang', fbLang);
      }
      ui.r1.style.visibility = ui.zhEl.textContent ? 'visible' : 'hidden';
      ui.r2.style.visibility = ui.enEl.textContent ? 'visible' : 'hidden';
    }, 150);
  }

  function checkRoute() {
    const vid = location.pathname === '/watch' ? (new URLSearchParams(location.search).get('v') || '') : '';
    if (vid === activeVid) return;
    activeVid = vid;
    if (vid) void initForVideo(vid);
    else { activeGen++; teardown(); }
  }

  chrome.storage.local.get([ON_KEY, YT_ON_KEY, MODE_KEY], r => {
    enabled = r[ON_KEY] !== false;
    ytEnabled = r[YT_ON_KEY] !== false;
    currentMode = r[MODE_KEY] === 'py' ? 'py' : 'jy';
    checkRoute();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[MODE_KEY]) currentMode = changes[MODE_KEY].newValue === 'py' ? 'py' : 'jy';
    let changed = false;
    if (changes[ON_KEY]) { enabled = changes[ON_KEY].newValue !== false; changed = true; }
    if (changes[YT_ON_KEY]) { ytEnabled = changes[YT_ON_KEY].newValue !== false; changed = true; }
    if (changed) {
      const prev = activeVid;
      activeVid = '';
      if (enabled && ytEnabled && prev) { activeVid = prev; void initForVideo(prev); }
      else { activeGen++; teardown(); }
    }
  });

  window.addEventListener('yt-navigate-finish', checkRoute);
  window.addEventListener('popstate', checkRoute);
  setInterval(checkRoute, 1000);
})();
