// youtube-w-subtitles/script-rendered.js — unified YouTube subtitle overlay (Cantonese & Mandarin).
// Works on free videos (manual or ASR) AND purchased/rented titles (Crunchyroll on YouTube).
// Save once as a Chrome DevTools Snippet (Sources -> Snippets -> New snippet, run with Cmd+Opt+I,
// Cmd+P, !yt, Enter) — zero pasting per episode.
//
// Features:
//   · Auto-detects Cantonese (yue / zh-HK -> jyutping) vs Mandarin (zh* -> pinyin); press `r` to switch
//     both the reading and the Convo Live target language.
//   · Subtitle navigation hotkeys: `a` previous subtitle, `s` repeat current subtitle, `d` next subtitle.
//   · Path 1: borrows the signed timedtext track and pre-translates the whole episode with Gemini.
//   · Path 2: falls back to mirroring rendered `.ytp-caption-segment` captions + live Gemini lines.
//   · Fullscreen-safe hover dictionary (borderless dark glass, DOM nodes only for Trusted Types).
//   · One-click `+ Convo · Canto/Mando` button inside the tooltip (plus `e` hotkey while hovering) saves
//     the word, original subtitle sentence, English translation, and video link to chinese-convo-live.
//
// SETUP: set KEY / CONVO_URL / CONVO_TOKEN below in your local Snippet (or save in localStorage).
// NEVER commit real keys or tokens.
(async () => {
  const KEY = 'YOUR_GEMINI_API_KEY';
  const CONVO_URL = 'YOUR_CONVO_LIVE_URL';
  const CONVO_TOKEN = 'YOUR_CONVO_LIVE_TOKEN';
  const READING = 'auto';                   // 'auto' | 'py' | 'jy'
  const USE_YT_ENGLISH = false;
  const MODEL = 'gemini-3.5-flash-lite', BATCH = 50, CONC = 8;
  const DICT_URL = 'https://wandlzhang.github.io/subtitle-everything/canto-dict.min.json', MAX_WORD = 8;
  const CAP = '.ytp-caption-segment';

  const getKey = () => (KEY !== 'YOUR_GEMINI_API_KEY' && KEY) || localStorage.getItem('yt-gemini-key') || '';
  const getConvoUrl = () => (CONVO_URL !== 'YOUR_CONVO_LIVE_URL' && CONVO_URL) || localStorage.getItem('yt-convo-url') || '';
  const getConvoToken = () => (CONVO_TOKEN !== 'YOUR_CONVO_LIVE_TOKEN' && CONVO_TOKEN) || localStorage.getItem('yt-convo-token') || '';

  const player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  const video = document.querySelector('video.html5-main-video') || document.querySelector('video');
  if (!player || !video) { alert('No YouTube player found.'); return; }

  const VID = new URLSearchParams(location.search).get('v') || '';
  if (window.YT_VID !== VID) { window.YT_TRACKS = {}; window.YT_TRACK_BODIES = {}; window.YT_VID = VID; }
  window.YT_TRACKS = window.YT_TRACKS || {};
  window.YT_TRACK_BODIES = window.YT_TRACK_BODIES || {};
  window.__ytNote = u => {
    try {
      const q = new URL(u, location.href).searchParams;
      const l = q.get('lang');
      if (l && q.get('v') === VID) window.YT_TRACKS[l] = u;
    } catch (e) {}
  };
  window.__ytNoteBody = (u, body) => {
    try {
      if (!body || !body.trim().startsWith('{')) return;
      const q = new URL(u, location.href).searchParams;
      const l = q.get('lang');
      if (l && q.get('v') === VID && !q.get('tlang')) window.YT_TRACK_BODIES[l] = body;
    } catch (e) {}
  };
  if (!window.YT_HOOKED) {
    window.YT_HOOKED = true;
    const of = window.fetch;
    window.fetch = function (...a) {
      const u = typeof a[0] === 'string' ? a[0] : (a[0] && a[0].url);
      const res = of.apply(this, a);
      if (typeof u === 'string' && u.includes('timedtext')) {
        window.__ytNote(u);
        res.then(r => r.clone().text().then(b => window.__ytNoteBody(u, b))).catch(() => {});
      }
      return res;
    };
    const oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u, ...a) {
      if (typeof u === 'string' && u.includes('timedtext')) {
        window.__ytNote(u);
        this.addEventListener('load', () => {
          try { if (typeof this.responseText === 'string') window.__ytNoteBody(u, this.responseText); } catch (e) {}
        }, { once: true });
      }
      return oo.call(this, m, u, ...a);
    };
  }
  for (const e of performance.getEntriesByType('resource')) if (e.name.includes('timedtext')) window.__ytNote(e.name);

  let D = {};
  try {
    const r = await fetch(DICT_URL);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    D = (await r.json()).entries || {};
  } catch (e) {
    console.warn('[yt] dictionary unavailable; overlay + English still running:', e.message);
  }
  console.log(`[yt] dictionary ready — ${Object.keys(D).length} headwords. video v=${VID}`);

  // Clean up any previous overlay or listeners from an earlier run on this SPA tab.
  if (window.__ytCleanup) { try { window.__ytCleanup(); } catch (e) {} }
  clearInterval(window.__ytTimer);
  clearInterval(window.__ytRenderTimer);
  document.getElementById('yt-dict-pop')?.remove();
  document.getElementById('yt-dict-overlay')?.remove();
  document.getElementById('yt-mirror')?.remove();

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const opt = (k, v) => { try { return v === undefined ? player.getOption('captions', k) : player.setOption('captions', k, v); } catch (e) { return null; } };
  const lc = s => String(s || '').toLowerCase();

  // Detect Chinese track (prefer yue -> zh-HK -> zh*) to pick Cantonese vs Mandarin automatically.
  let prTracks = [];
  try { prTracks = player.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []; } catch (e) {}
  const optTracks = opt('tracklist') || [];
  const allTracks = [...prTracks, ...optTracks];
  const pickTrack = list => (
    list.find(t => lc(t.languageCode).startsWith('yue')) ||
    list.find(t => lc(t.languageCode) === 'zh-hk') ||
    list.find(t => lc(t.languageCode).startsWith('zh')) ||
    null
  );
  let picked = pickTrack(allTracks);
  const ccBtn = document.querySelector('.ytp-subtitles-button');
  const ccOn = () => ccBtn && ccBtn.getAttribute('aria-pressed') === 'true';

  // If no tracks listed yet and CC is off, briefly click CC so the player loads its captions module.
  if (!picked && !Object.keys(window.YT_TRACKS).length && ccBtn && !ccOn()) {
    ccBtn.click();
    await sleep(650);
    picked = pickTrack([...(opt('tracklist') || []), ...prTracks]);
  }

  const seenTrackKey = Object.keys(window.YT_TRACKS).find(k => lc(k).startsWith('yue') || lc(k).startsWith('zh')) || '';
  const detectedCode = (picked && picked.languageCode) || seenTrackKey || '';
  const detectedIsCanto = lc(detectedCode).startsWith('yue') || lc(detectedCode).startsWith('zh-hk');
  const hasDetectedLang = !!detectedCode;
  const isAsr = !!(picked && picked.kind === 'asr');

  let mode = READING === 'jy' ? 'jy' : READING === 'py' ? 'py' : (hasDetectedLang ? (detectedIsCanto ? 'jy' : 'py') : 'py');
  const currentLang = () => (mode === 'jy' ? 'cantonese' : 'mandarin');
  const currentLangBadge = () => (mode === 'jy' ? 'Canto' : 'Mando');
  const currentPromptLang = () => (currentLang() === 'cantonese' ? 'Hong Kong colloquial Cantonese' : 'Mandarin Chinese');

  // ---- borderless overlay mounted inside the player (survives fullscreen) ----
  const FONT = '"Chiron Hei HK","PingFang SC","PingFang HK","Noto Sans SC","Noto Sans HK",system-ui';
  const box = document.createElement('div');
  box.id = 'yt-mirror';
  box.style.cssText = 'position:absolute;left:50%;bottom:13%;transform:translateX(-50%);z-index:1000;max-width:90%;text-align:center;pointer-events:auto;font-family:' + FONT;
  const mk = (c, s) => {
    const d = document.createElement('div');
    d.style.cssText = 'display:inline-block;margin:2px;padding:4px 14px;background:rgba(12,14,18,.82);border:0;border-radius:9px;box-shadow:0 4px 16px rgba(0,0,0,.38);color:' + c + ';font-size:' + s + 'px;text-shadow:0 1px 3px rgba(0,0,0,.8)';
    return d;
  };
  const zhEl = mk('#7fd7ff', 28), enEl = mk('#ffd479', 19);
  const r1 = document.createElement('div'); r1.append(zhEl);
  const r2 = document.createElement('div'); r2.append(enEl);
  box.append(r1, r2);
  player.appendChild(box);

  // Clicking a word on the subtitle overlay must not pause/unpause YouTube.
  box.addEventListener('click', e => { e.stopPropagation(); });
  box.addEventListener('dblclick', e => { e.stopPropagation(); });

  const grip = document.createElement('div');
  grip.className = 'yt-grip';
  grip.textContent = '⠿ drag';
  grip.title = 'drag to move subtitles';
  grip.style.cssText = 'position:absolute;left:50%;top:-22px;transform:translateX(-50%);padding:1px 10px;border:0;border-radius:8px 8px 0 0;background:rgba(12,14,18,.68);color:#c9ccd1;font-size:12px;line-height:20px;cursor:move;user-select:none;touch-action:none;opacity:.55';
  box.append(grip);
  grip.onmouseenter = () => { grip.style.opacity = '1'; };
  grip.onmouseleave = () => { grip.style.opacity = '.55'; };
  for (const t of ['mousedown', 'click', 'dblclick']) grip.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); });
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

  // ---- fullscreen-safe borderless tooltip with + Convo Live button ----
  const pop = document.createElement('div');
  pop.id = 'yt-dict-pop';
  pop.style.cssText = 'position:fixed;z-index:2147483647;max-width:360px;padding:10px 13px;border-radius:12px;background:rgba(17,19,23,.96);color:#e8eaed;font-size:14px;line-height:1.45;pointer-events:auto;box-shadow:0 10px 28px rgba(0,0,0,.55);border:0;display:none;text-align:left;font-family:' + FONT;
  const mountPop = () => {
    const h = document.fullscreenElement || document.webkitFullscreenElement || document.body;
    if (h && pop.parentNode !== h) h.appendChild(pop);
  };
  mountPop();

  window.ytNative = (show = false) => {
    for (const el of document.querySelectorAll('.ytp-caption-window-container')) {
      el.style.opacity = show ? '1' : '0';
      el.style.pointerEvents = 'none';
    }
  };
  ytNative(false);

  // ---- borrow signed Chinese track ----
  let borrowing = false;
  const seen = pre => Object.entries(window.YT_TRACKS).find(([l]) => lc(l).startsWith(lc(pre)));
  const borrow = async (targetCode, forceFresh = false) => {
    if (!forceFresh && targetCode && seen(targetCode)) return seen(targetCode);
    const list = opt('tracklist') || [];
    const want = (targetCode && list.find(t => lc(t.languageCode) === lc(targetCode))) || pickTrack(list);
    if (!want) return null;
    if (forceFresh) {
      for (const k of Object.keys(window.YT_TRACKS)) {
        if (lc(k).startsWith(lc(want.languageCode))) delete window.YT_TRACKS[k];
      }
    }
    const cur = opt('track');
    borrowing = true;
    try {
      opt('track', {});
      await sleep(350);
      opt('track', want);
      for (let i = 0; i < 30 && !seen(want.languageCode); i++) await sleep(150);
    } finally {
      opt('track', cur && cur.languageCode ? cur : want);
      await sleep(250);
      borrowing = false;
    }
    return seen(want.languageCode);
  };
  const parseJson3 = data => {
    const out = [];
    for (const ev of (data.events || [])) {
      if (!ev.segs || ev.aAppend) continue;
      const t = ev.segs.map(s => s.utf8).join('').split('\n').join(' ').trim();
      if (t) out.push({ start: ev.tStartMs, end: ev.tStartMs + (ev.dDurationMs || 2000), text: t, en: '' });
    }
    out.sort((a, b) => a.start - b.start);
    for (let i = 0; i < out.length - 1; i++) if (out[i].end > out[i + 1].start) out[i].end = out[i + 1].start - 1;
    return out;
  };
  const pull = async (hit, pick) => {
    const cachedBody = hit && window.YT_TRACK_BODIES && window.YT_TRACK_BODIES[hit[0]];
    if (cachedBody && (!pick || lc(hit[0]) === lc(pick.languageCode))) {
      try {
        const parsed = parseJson3(JSON.parse(cachedBody));
        if (parsed.length) {
          console.log(`[yt] timedtext intercepted · ${cachedBody.length} bytes · lang=${hit[0]}`);
          return parsed;
        }
      } catch (e) {}
    }
    const u = new URL(hit[1]);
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
      console.log(`[yt] timedtext ${r.status} · ${body.length} bytes · lang=${u.searchParams.get('lang')}`);
      return body ? parseJson3(JSON.parse(body)) : [];
    } catch (e) {
      console.warn('[yt] track fetch failed', e);
      return [];
    } finally {
      clearTimeout(tm);
    }
  };

  let cues = [];
  let zhHit = await borrow(detectedCode || 'zh', false);
  if (zhHit) {
    cues = await pull(zhHit, picked);
    if (!cues.length) {
      zhHit = await borrow(detectedCode || 'zh', true);
      if (zhHit) cues = await pull(zhHit, picked);
    }
    console.log(`[yt] track "${zhHit ? zhHit[0] : detectedCode}" (${currentLang()}) — ${cues.length} cues, preloading.`);
  } else if (picked && Object.keys(window.YT_TRACKS).length) {
    const anyHit = Object.entries(window.YT_TRACKS)[0];
    cues = await pull(anyHit, picked);
    console.log(`[yt] rewritten track "${picked.languageCode}" (${currentLang()}) — ${cues.length} cues.`);
  }
  if (!cues.length) console.log('[yt] mirroring rendered captions + live Gemini translation.');
  else if (ccOn()) ccBtn.click();
  window.__cues = cues;

  const at = ms => {
    let lo = 0, hi = cues.length - 1, best = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (cues[m].start <= ms) { best = m; lo = m + 1; } else hi = m - 1;
    }
    if (best < 0) return null;
    const c = cues[best];
    return ms <= c.end + 400 ? c : null;
  };

  const seenLines = [];
  const stepCue = (list, ms, dir) => {
    if (!list.length) return null;
    let lo = 0, hi = list.length - 1, idx = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (list[m].start <= ms + 50) { idx = m; lo = m + 1; } else hi = m - 1;
    }
    if (idx < 0) return dir < 0 ? null : list[0];
    if (dir > 0) return idx + 1 < list.length ? list[idx + 1] : null;
    if (dir === 0) return list[idx];
    const end = typeof list[idx].end === 'number' ? list[idx].end : Infinity;
    if (ms > end + 400) return list[idx];
    return list[Math.max(0, idx - 1)];
  };

  // ---- dictionary + Convo Live save ----
  const MARKS = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', 'ü': 'ǖǘǚǜ', A: 'ĀÁǍÀ', E: 'ĒÉĚÈ', I: 'ĪÍǏÌ', O: 'ŌÓǑÒ', U: 'ŪÚǓÙ', 'Ü': 'ǕǗǙǛ', n: ['n\u0304', 'ń', 'ň', 'ǹ'], m: ['m\u0304', 'ḿ', 'm\u030C', 'm\u0300'], N: ['N\u0304', 'Ń', 'Ň', 'Ǹ'], M: ['M\u0304', 'Ḿ', 'M\u030C', 'M\u0300'] };
  const vowelIndex = s => { const l = s.toLowerCase(); for (const v of 'aoe') { const i = l.indexOf(v); if (i >= 0) return i; } let k = -1; for (let j = 0; j < l.length; j++) if ('iuü'.includes(l[j])) k = j; if (k < 0) { const n = l.indexOf('n'), m = l.indexOf('m'); k = n < 0 ? m : m < 0 ? n : Math.min(n, m); } return k; };
  const accent = sy => { const o = (sy || '').trim(), dg = o.charAt(o.length - 1); if (!o || dg < '0' || dg > '9') return o; const s = o.slice(0, -1).split('u:').join('ü').split('U:').join('Ü').split('v').join('ü').split('V').join('Ü'), t = +dg; if (![...s].some(c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === 'ü' || c === 'Ü')) return o; if (t < 1 || t > 4) return s; const i = vowelIndex(s), mk = i < 0 ? null : MARKS[s.charAt(i)]; return mk ? s.slice(0, i) + mk[t - 1] + s.slice(i + 1) : o; };
  const syllables = rd => { const out = []; for (const tok of (rd || '').split(' ')) { let cur = ''; for (let i = 0; i < tok.length; i++) { cur += tok[i]; const dg = tok[i] >= '0' && tok[i] <= '9', nx = tok[i + 1] >= '0' && tok[i + 1] <= '9'; if (dg && !nx) { out.push(cur); cur = ''; } } if (cur) out.push(cur); } return out; };
  const isCJK = ch => { if (!ch) return false; const c = ch.codePointAt(0); return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff); };
  const tone = s => ({ '1': '#e15a5a', '2': '#e6a13a', '3': '#3fae4f', '4': '#5a8fe1', '5': '#b06fe0', '6': '#9aa0a6' }[(s || '').trim().slice(-1)] || '#c9ccd1');
  const fwd = (t, i) => { const m = Math.min(MAX_WORD, t.length - i); for (let n = m; n >= 1; n--) { const w = t.substr(i, n); if (D[w]) return { word: w, entries: D[w] }; } return null; };

  let last = null, pinned = false, hideTimer = null, saveBtn = null;
  const compose = (word, key) => { const out = []; for (const ch of word) { const ce = D[ch]; const v = ce && ce[0] && (ce[0][key] || '').trim(); if (!v) return ''; out.push(syllables(v)[0]); } return out.join(' '); };
  const readingFor = (word, e) => {
    const want = mode, other = mode === 'py' ? 'jy' : 'py';
    const own = (e[want] || '').trim(); if (own) return { rd: own, isPy: mode === 'py' };
    const c = compose(word, want); if (c) return { rd: c, isPy: mode === 'py' };
    return { rd: (e[other] || '').trim(), isPy: mode !== 'py', alt: true };
  };

  const setBtnState = (btn, label, st) => {
    if (!btn) return;
    btn.textContent = label;
    if (st === 'ok') { btn.style.background = 'rgba(108,208,127,.20)'; btn.style.color = '#6cd07f'; }
    else if (st === 'warn') { btn.style.background = 'rgba(255,212,121,.22)'; btn.style.color = '#ffd479'; }
    else if (st === 'err') { btn.style.background = 'rgba(242,128,122,.20)'; btn.style.color = '#f2807a'; }
    else { btn.style.background = 'rgba(127,215,255,.18)'; btn.style.color = '#7fd7ff'; }
  };

  const clearNearBox = () => { pop.querySelector('#yt-near-box')?.remove(); };

  const showNearMatches = (m, btn, matches) => {
    clearNearBox();
    pinned = true;
    m._pendingForce = true;
    const boxEl = document.createElement('div');
    boxEl.id = 'yt-near-box';
    boxEl.style.cssText = 'margin-top:8px;padding:7px 9px;border:0;border-radius:9px;background:rgba(255,212,121,.10);display:flex;flex-direction:column;gap:5px';
    const title = document.createElement('div');
    title.textContent = 'Close match in Convo Live';
    title.style.cssText = 'font-size:11px;font-weight:600;color:#ffd479';
    boxEl.appendChild(title);
    for (const hit of matches) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px';
      const info = document.createElement('div');
      info.style.cssText = 'min-width:0;line-height:1.3';
      const w = document.createElement('b');
      w.textContent = hit.simplified || '';
      w.style.cssText = 'color:#e8eaed;font-size:13px';
      info.appendChild(w);
      if (hit.reason) {
        const rs = document.createElement('span');
        rs.textContent = ' · ' + hit.reason;
        rs.style.cssText = 'color:#9aa0a6;font-size:11px';
        info.appendChild(rs);
      }
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.textContent = 'Use';
      useBtn.style.cssText = 'border:0;border-radius:999px;padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer;background:rgba(127,215,255,.18);color:#7fd7ff;flex-shrink:0;font-family:' + FONT;
      useBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        void saveToConvoLive(m, btn, { targetDocId: hit.id, matchWord: hit.simplified });
      });
      row.append(info, useBtn);
      boxEl.appendChild(row);
    }
    const foot = pop.lastElementChild;
    if (foot) pop.insertBefore(boxEl, foot);
    else pop.appendChild(boxEl);
    setBtnState(btn, 'Add anyway', 'warn');
    const rect = pop.getBoundingClientRect();
    if (rect.bottom > innerHeight - 6) pop.style.top = Math.max(4, innerHeight - pop.offsetHeight - 6) + 'px';
  };

  const saveToConvoLive = async (m, btn, extra) => {
    if (!m) return;
    const url = getConvoUrl(), tok = getConvoToken();
    if (!url || !tok) { setBtnState(btn, 'Set Convo URL/token', 'err'); return; }
    const opts = extra || (m._pendingForce ? { force: true } : {});
    const payload = {
      action: 'add_vocab',
      word: m.word,
      language: currentLang(),
      sentence: m.sentence || zhEl.textContent || '',
      translation: m.translation || enEl.textContent || '',
      sourceUrl: location.href,
      sourceTitle: document.title || '',
    };
    if (opts.force) payload.force = true;
    if (opts.targetDocId) payload.targetDocId = opts.targetDocId;
    console.log('[yt] Convo Live save request:', payload);
    setBtnState(btn, 'Saving…', 'idle');
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify(payload),
      });
      const text = await r.text();
      console.log('[yt] Convo Live save response:', r.status, text);
      if (!r.ok) {
        let msg = 'HTTP ' + r.status;
        try { msg = JSON.parse(text).error || msg; } catch (e) {}
        setBtnState(btn, msg, 'err');
        return;
      }
      const data = JSON.parse(text);
      if (data.needsConfirm && Array.isArray(data.matches) && data.matches.length) {
        showNearMatches(m, btn, data.matches);
        return;
      }
      m._pendingForce = false;
      clearNearBox();
      if (opts.targetDocId) {
        setBtnState(btn, 'Updated ' + (data.simplified || opts.matchWord || '') + ' ✓', 'ok');
      } else {
        setBtnState(btn, data.created === false ? 'Updated ✓' : 'Saved ✓', 'ok');
      }
    } catch (e) {
      console.warn('[yt] Convo Live save failed:', e);
      setBtnState(btn, 'Network error', 'err');
    }
  };

  const render = m => {
    m._pendingForce = false;
    mountPop();
    while (pop.firstChild) pop.removeChild(pop.firstChild);
    const head = document.createElement('div');
    head.textContent = m.word;
    head.style.cssText = 'font-size:22px;font-weight:700;margin-bottom:3px';
    pop.appendChild(head);
    for (const e of m.entries.slice(0, 5)) {
      const row = document.createElement('div');
      row.style.margin = '3px 0';
      const r = readingFor(m.word, e);
      for (const syl of syllables(r.rd)) {
        const b = document.createElement('b');
        b.textContent = (r.isPy ? accent(syl) : syl) + ' ';
        b.style.color = tone(syl);
        row.appendChild(b);
      }
      if (r.alt) {
        const w = document.createElement('span');
        w.textContent = r.isPy ? '(pinyin — no jyutping) ' : '(jyutping — no pinyin) ';
        w.style.color = '#7b8087';
        row.appendChild(w);
      }
      const d = document.createElement('span');
      d.textContent = e.d.slice(0, 4).join('; ');
      d.style.color = '#c9ccd1';
      row.appendChild(d);
      pop.appendChild(row);
    }
    const foot = document.createElement('div');
    foot.style.cssText = 'margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;color:#7b8087';
    const hint = document.createElement('span');
    hint.textContent = (mode === 'py' ? 'pinyin' : 'jyutping') + ' · r switch · e save';
    foot.appendChild(hint);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText = 'border:0;border-radius:999px;padding:4px 10px;font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.2;font-family:' + FONT;
    setBtnState(btn, '+ Convo · ' + currentLangBadge(), 'idle');
    btn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      void saveToConvoLive(m, btn);
    });
    saveBtn = btn;
    foot.appendChild(btn);

    pop.appendChild(foot);
    pop.style.display = 'block';
  };

  const place = (x, y) => {
    const w = pop.offsetWidth, h = pop.offsetHeight, pad = 10;
    let nx = x + pad, ny = y + pad;
    if (nx + w > innerWidth) nx = x - w - pad;
    if (ny + h > innerHeight) ny = y - h - pad;
    pop.style.left = Math.max(4, nx) + 'px';
    pop.style.top = Math.max(4, ny) + 'px';
  };
  const hide = () => { clearTimeout(hideTimer); pinned = false; pop.style.display = 'none'; last = null; saveBtn = null; };
  const scheduleHide = () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => { if (!pinned) hide(); }, 220); };

  pop.addEventListener('mouseenter', () => { clearTimeout(hideTimer); });
  pop.addEventListener('mouseleave', () => { if (!pinned) scheduleHide(); });

  const caret = (x, y) => {
    if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r && { node: r.startContainer, off: r.startOffset }; }
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p && { node: p.offsetNode, off: p.offset }; }
    return null;
  };
  const hitChar = (node, off, x) => {
    const len = (node.nodeValue || '').length, r = document.createRange();
    for (const i of [off - 1, off]) {
      if (i < 0 || i >= len) continue;
      r.setStart(node, i); r.setEnd(node, i + 1);
      const b = r.getBoundingClientRect();
      if (x >= b.left && x <= b.right) return i;
    }
    return Math.min(off, len - 1);
  };

  box.addEventListener('mousemove', e => {
    if (pinned) return;
    const c = caret(e.clientX, e.clientY);
    if (!c || !c.node || c.node.nodeType !== 3) return scheduleHide();
    const t = c.node.nodeValue || '';
    const i = hitChar(c.node, c.off, e.clientX);
    if (!isCJK(t.charAt(i))) return scheduleHide();
    clearTimeout(hideTimer);
    const m = fwd(t, i);
    if (!m) return scheduleHide();
    m.sentence = zhEl.textContent || t;
    m.translation = enEl.textContent || '';
    if (!last || last.word !== m.word) { last = m; render(m); }
    else { last.sentence = m.sentence; last.translation = m.translation; }
    place(e.clientX, e.clientY);
  });
  box.addEventListener('mouseleave', () => { if (!pinned) scheduleHide(); });
  box.addEventListener('click', e => {
    const c = caret(e.clientX, e.clientY);
    if (!c || !c.node || c.node.nodeType !== 3) return;
    const t = c.node.nodeValue || '';
    const i = hitChar(c.node, c.off, e.clientX);
    if (!isCJK(t.charAt(i))) return;
    const m = fwd(t, i);
    if (!m) return;
    m.sentence = zhEl.textContent || t;
    m.translation = enEl.textContent || '';
    clearTimeout(hideTimer);
    last = m;
    pinned = true;
    render(m);
    place(e.clientX, e.clientY);
  });

  const onDocClick = e => {
    if (!pinned) return;
    if (pop.contains(e.target) || box.contains(e.target)) return;
    hide();
  };
  const jumpCue = dir => {
    const list = cues.length ? cues : seenLines;
    const target = stepCue(list, video.currentTime * 1000, dir);
    if (!target) return false;
    hide();
    video.currentTime = target.start / 1000;
    if (cues.length) {
      zhEl.textContent = target.text || '';
      enEl.textContent = target.en || '';
      r1.style.visibility = zhEl.textContent ? 'visible' : 'hidden';
      r2.style.visibility = enEl.textContent ? 'visible' : 'hidden';
    }
    return true;
  };

  const onDocKey = e => {
    if (e.key === 'Escape' && pinned) { hide(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    const k = String(e.key || '').toLowerCase();
    if (k === 'r') {
      mode = mode === 'py' ? 'jy' : 'py';
      if (last) render(last);
    } else if (k === 'e' && last && pop.style.display === 'block') {
      e.preventDefault();
      e.stopPropagation();
      void saveToConvoLive(last, saveBtn);
    } else if (k === 'a' || k === 's' || k === 'd') {
      const dir = k === 'a' ? -1 : k === 's' ? 0 : 1;
      e.preventDefault();
      e.stopPropagation();
      jumpCue(dir);
    }
  };
  document.addEventListener('click', onDocClick, true);
  document.addEventListener('keydown', onDocKey, true);
  window.__ytCleanup = () => {
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onDocKey, true);
  };

  // ---- render loop ----
  const nativeText = () => [...document.querySelectorAll(CAP)].map(s => s.textContent).join(' ').split('\n').join(' ').trim();
  const liveCache = new Map();
  let shownZh = '', seq = 0;
  const translateOne = async text => {
    const apiKey = getKey();
    if (!apiKey) return '';
    if (liveCache.has(text)) return liveCache.get(text);
    const pr = `Translate this ${currentPromptLang()} subtitle line to natural English. Reply with the translation only, no quotes.\n\n${text}`;
    let status = 0, body = '';
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: pr }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 256 } }),
      });
      status = r.status; body = await r.text();
      console.debug(`[yt] ${MODEL} live line, response ${status}:`, text, body);
      const out = JSON.parse(body).candidates[0].content.parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
      liveCache.set(text, out);
      return out;
    } catch (e) {
      console.warn(`[yt] ${MODEL} failed on a live line: HTTP ${status}, ${e.message}. Response body:`, body);
      return '';
    }
  };

  window.__ytRenderTimer = setInterval(() => {
    ytNative(false);
    if (borrowing) return;
    if (cues.length) {
      const c = at(video.currentTime * 1000);
      zhEl.textContent = c ? c.text : '';
      enEl.textContent = c ? (c.en || '') : '';
    } else {
      const text = nativeText();
      if (text !== shownZh) {
        const nowMs = video.currentTime * 1000;
        const prev = seenLines.length ? seenLines[seenLines.length - 1] : null;
        if (prev && prev.end === Infinity) prev.end = Math.max(prev.start, nowMs - 1);
        shownZh = text;
        zhEl.textContent = text;
        if (text) {
          const dup = seenLines.find(x => x.text === text && Math.abs(x.start - nowMs) < 1500);
          if (!dup) {
            seenLines.push({ start: nowMs, end: Infinity, text });
            seenLines.sort((a, b) => a.start - b.start);
          }
        }
        if (!text || !getKey()) enEl.textContent = '';
        else { const mine = ++seq; translateOne(text).then(out => { if (mine === seq) enEl.textContent = out; }); }
      }
    }
    r1.style.visibility = zhEl.textContent ? 'visible' : 'hidden';
    r2.style.visibility = enEl.textContent ? 'visible' : 'hidden';
  }, 120);
  console.log(`[yt] overlay active (${currentLang()}, ${mode}) · a prev · s repeat · d next · e save · r switch.`);

  // ---- batch English translation ----
  if (USE_YT_ENGLISH && cues.length) {
    const enHit = await borrow('en');
    if (enHit) {
      const enCues = await pull(enHit, null);
      for (const c of cues) {
        let lo = 0, hi = enCues.length - 1, best = -1;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (enCues[m].start <= c.start + 300) { best = m; lo = m + 1; } else hi = m - 1; }
        if (best >= 0) c.en = enCues[best].text;
      }
      return;
    }
  }
  const apiKey = getKey();
  if (!apiKey) { console.log('[yt] no Gemini KEY — Chinese + dictionary + Convo Live save only.'); return; }
  if (!cues.length) { console.log('[yt] English: Gemini, one line at a time.'); return; }

  const SCHEMA = { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, en: { type: 'STRING' } }, required: ['i', 'en'] } };
  const tr = async (texts, s) => {
    const span = `cues ${s + 1}-${s + texts.length}`;
    const pr = `Translate each ${currentPromptLang()} subtitle line to natural English` + (isAsr ? ' (auto-transcribed; may have ASR errors — infer meaning)' : '') + `. Return ONLY a JSON array of {"i":int,"en":string} for every input.\n\n` + JSON.stringify(texts.map((t, i) => ({ i, zh: t })));
    const req = { contents: [{ parts: [{ text: pr }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.2, maxOutputTokens: 32768 } };
    console.debug(`[yt] ${MODEL} request, ${span}:`, req);
    for (let a = 1; a <= 2; a++) {
      let status = 0, body = '';
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
        });
        status = r.status; body = await r.text();
        console.debug(`[yt] ${MODEL} response ${status}, ${span}:`, body);
        const parts = JSON.parse(body).candidates[0].content.parts;
        const arr = JSON.parse(parts.filter(p => !p.thought).map(p => p.text || '').join(''));
        const o = texts.map(() => '');
        arr.forEach(x => { if (x.i >= 0 && x.i < o.length) o[x.i] = x.en; });
        return o;
      } catch (e) {
        console.warn(`[yt] ${MODEL} failed on ${span}, attempt ${a} of 2: HTTP ${status}, ${e.message}. Response body:`, body);
      }
    }
    return texts.map(() => '');
  };
  const t0 = performance.now();
  const starts = [];
  for (let i = 0; i < cues.length; i += BATCH) starts.push(i);
  let done = 0;
  for (let k = 0; k < starts.length; k += CONC) {
    await Promise.all(starts.slice(k, k + CONC).map(async s => {
      const out = await tr(cues.slice(s, s + BATCH).map(c => c.text), s);
      out.forEach((t, j) => cues[s + j].en = t);
      done += Math.min(BATCH, cues.length - s);
      console.log('[yt] translated', done, '/', cues.length);
    }));
  }
  console.log(`[yt] English ready in ${Math.round((performance.now() - t0) / 1000)} s · ${cues.filter(c => c.en).length} of ${cues.length} lines translated.`);
})();
