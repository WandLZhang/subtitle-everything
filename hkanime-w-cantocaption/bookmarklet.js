// hkanime-w-cantocaption — ONE paste. Overlays a CantoCaptions 口語 .srt on hkanime, with a
// scrollable phrase strip (click the line you actually hear to sync), a hover dictionary
// (tone-coloured jyutping + English), and an optional Gemini English line.
//
// SETUP: set SHOW + EP below. EP is the hkanime `x` number PLUS ONE (hkanime is 0-indexed:
// /122x51 is episode 52). Set KEY only if you want the English line. NEVER commit a real key.
//
// SYNCING: community srts are timed to their own release (usually a BD), so they won't match a
// stream out of the box. Just CLICK the phrase in the strip that you're hearing right now — the
// offset snaps to it. Click again any time it drifts. ✂ cut here adds a breakpoint when a stream
// removes something mid-episode (see Code Geass below), so each stretch keeps its own offset.
(async () => {
  const SHOW = 'sakura';                 // sakura | sakuramovie2 | clearcard | codegeass | gintama | hxh | spyfamily | spyfamily2 | drslump
  const EP = 1;                          // hkanime x-number + 1
  const KEY = 'YOUR_GEMINI_API_KEY';     // optional English line (https://aistudio.google.com/apikey)

  const MODEL = 'gemini-flash-lite-latest', BATCH = 50, CONC = 8;
  const DICT_URL = 'https://storage.googleapis.com/wz-convo-live-canto-dict/canto-dict.min.json', MAX_WORD = 8;
  const RADIUS = 4;                      // phrases shown either side in the strip
  const BOTTOM = '9%';                   // raise it (about '17%') when the video has burned-in subtitles

  // ---- show registry -------------------------------------------------------------------
  // Each show lists its CantoCaptions folder and picks the file by episode tag. Hand-built URLs
  // broke for every show when the corpus moved everything under Anime/ and renamed the files
  // (CRC hashes, [CCAI] prefixes) in early Oct 2026; a listing survives that. The contents API is
  // CORS-open on public repos, and one request per paste fits the 60-an-hour limit.
  const p2 = n => String(n).padStart(2, '0'), p3 = n => String(n).padStart(3, '0'), enc = encodeURIComponent;
  const listMatch = async (dir, hit) => {
    const api = 'https://api.github.com/repos/notHulK11/CantoCaptions/contents/Subtitles/' + dir.split('/').map(enc).join('/');
    try {
      const items = await (await fetch(api)).json();
      if (!Array.isArray(items)) { console.warn('[wp] GitHub listing failed for', dir, items); return []; }
      return items.filter(i => i.name.endsWith('.srt') && hit(i.name)).map(i => i.download_url);
    } catch (e) { console.warn('[wp] could not list', dir, e); return []; }
  };
  const SER = 'Series/Dubbed (AI-generated)/Anime/', MOV = 'Movies/Dubbed (AI-generated)/Anime/';
  const SHOWS = {
    // " - 65 (" and never the bare digits: "E058" also sits inside CRC hashes like [C0E058A0].
    sakura: { title: '百變小櫻 MAGIC 咭 · Cardcaptor Sakura (70 eps)', urls: ep => listMatch(SER + 'Cardcaptor Sakura [1] - Original (1998)', n => n.includes(` - ${p2(ep)} (`)) },
    sakuramovie2: { title: '百變小櫻 劇場版 · The Sealed Card', urls: () => listMatch(MOV + 'CardCaptor Sakura - The Sealed Card', () => true) },
    // No offset: on ep 1, 129 lines matched hkanime's own subtitle track with a 0.03 s median gap.
    clearcard: { title: '百變小櫻Clear咭 · Cardcaptor Sakura: Clear Card (22 eps)', urls: ep => listMatch(SER + 'Cardcaptor Sakura [2] - Clear Card (2018)/BD', n => n.includes(`Hen~ ${p2(ep)} (`)) },
    codegeass: {
      title: '叛逆的魯魯修 · Code Geass (50 eps, S1+S2)',
      // hkanime cuts the OP, so the offset steps partway in. These segments are a decent starting
      // point for E01; click a phrase to correct per episode.
      segments: [{ at: 0, off: 0 }, { at: 117, off: 92.6 }],
      urls: ep => { const s = ep <= 25 ? 1 : 2, e = ep <= 25 ? ep : ep - 25; return listMatch(SER + `Code Geass (2006)/S${s}`, n => n.includes(`S0${s}E${p2(e)} `)); },
    },
    gintama: {
      title: '銀魂 · Gintama (316 eps)',
      urls: ep => { // filenames carry the GLOBAL number in (nnn); seasons start at these globals; 001-002 share one file
        const starts = [1, 50, 100, 151, 202, 253, 266];
        let s = 1; for (let i = 0; i < starts.length; i++) if (ep >= starts[i]) s = i + 1;
        return listMatch(SER + `Gintama (2006)/S${s}`, n => n.includes(`(${p3(ep)})`) || n.includes(`(${p3(ep)}-`) || n.includes(`-${p3(ep)})`));
      },
    },
    hxh: { title: '全職獵人 1999 · Hunter x Hunter', urls: ep => listMatch(SER + 'Hunter x Hunter (1999)', n => n === `[CCAI] ${p2(ep)}.srt`) },
    // hkanime gives each season its own page, so each is its own key and EP starts at 1.
    // +0.9 s measured on ep 2: six lines matched against hkanime's own 書面語 subtitle track, which
    // is timed to its video, put the srt 0.89–0.95 s behind it.
    spyfamily: { title: 'SPY×FAMILY 間諜家家酒 S1 (25 eps)', segments: [{ at: 0, off: 0.9 }], urls: ep => listMatch(SER + 'Spy x Family (2022)/S1 - BD', n => n.includes(`S01E${p2(ep)}-`)) },
    spyfamily2: { title: 'SPY×FAMILY 間諜家家酒 S2 (12 eps)', urls: ep => listMatch(SER + 'Spy x Family (2022)/S2 - BD', n => n.includes(`S02E${p2(ep)}-`)) },
    drslump: { title: 'IQ博士 · Dr. Slump (243 eps)', urls: ep => listMatch(SER + 'Dr. Slump (1981)', n => n.includes(`.E${p3(ep)}.`)) },
  };
  const cfg = SHOWS[SHOW]; if (!cfg) { alert('Unknown SHOW. Options: ' + Object.keys(SHOWS).join(', ')); return; }
  window.SUB_SEGMENTS = (cfg.segments || [{ at: 0, off: 0 }]).map(s => ({ ...s }));

  const toMs = t => { t = t.trim().replace(',', '.'); const p = t.split(':'), s = (p[2] || '0').split('.'); return ((+p[0] * 60 + +p[1]) * 60 + +s[0]) * 1000 + +((s[1] || '0').padEnd(3, '0').slice(0, 3)); };
  const parse = x => { x = x.split('\r').join(''); if (x.charCodeAt(0) === 0xFEFF) x = x.slice(1); const c = []; for (const b of x.split('\n\n')) { const l = b.split('\n'); let i = l.findIndex(z => z.indexOf(' --> ') > -1); if (i < 0) continue; const tc = l[i].split(' --> '), s = toMs(tc[0]), e = toMs((tc[1] || '').split(' ')[0]), t = l.slice(i + 1).join('\n').trim(); if (t && e > s) c.push({ start: s, end: e, text: t, en: '' }); } return c; };

  // bwp-video is Bilibili's stand-in for <video> on some streams; it has the same currentTime.
  const v = document.querySelector('video') || document.querySelector('bwp-video'); if (!v) { alert('start playback first'); return; }
  let raw = null;
  for (const u of await cfg.urls(EP)) { try { const r = await fetch(u); if (r.ok) { raw = await r.text(); console.log('[wp]', decodeURIComponent(u.split('/').pop())); break; } } catch (e) {} }
  if (!raw) { alert(`No srt found for ${SHOW} ep ${EP}. Check the episode number (hkanime x-number + 1).`); return; }
  const cues = parse(raw); cues.sort((a, b) => a.start - b.start); window.__cues = cues;
  console.log(`[wp] ${cfg.title} · ep ${EP} · ${cues.length} cues`);

  document.getElementById('wp-overlay')?.remove(); document.getElementById('wp-pop')?.remove();
  const box = document.createElement('div'); box.id = 'wp-overlay';
  box.style.cssText = `position:fixed;left:50%;bottom:${BOTTOM};transform:translateX(-50%);z-index:2147483647;width:92%;max-width:1400px;text-align:center;pointer-events:auto;font-family:"Chiron Hei HK","PingFang HK","Noto Sans HK",system-ui`;
  const strip = document.createElement('div');
  strip.style.cssText = 'display:flex;gap:10px;align-items:center;overflow-x:auto;scrollbar-width:thin;padding:8px 10px;background:rgba(0,0,0,.62);border-radius:10px;white-space:nowrap';
  const enWrap = document.createElement('div');
  const enLine = document.createElement('div');
  enLine.style.cssText = 'display:inline-block;margin-top:6px;padding:3px 12px;background:rgba(0,0,0,.62);border-radius:7px;color:#ffd479;font-size:19px;text-shadow:0 2px 4px #000';
  enWrap.append(enLine);
  const bar = document.createElement('div');
  bar.style.cssText = 'margin-top:7px;display:inline-flex;gap:6px;align-items:center;background:rgba(0,0,0,.78);padding:6px 10px;border-radius:9px;font-size:13px;color:#e8eaed';
  box.append(strip, enWrap, bar);
  // Drag handle. The strip can't be the handle, because mousedown there syncs to a phrase. The
  // grip sits above the strip, so it stays after "hide bar". The first drag swaps the centred
  // bottom anchor for plain left/top pixels. Capture-phase listeners keep the player from eating
  // the moves.
  const grip = document.createElement('div'); grip.textContent = '⠿ drag'; grip.title = 'drag to move the subtitles';
  grip.style.cssText = 'position:absolute;left:10px;top:-24px;padding:2px 10px;border-radius:7px 7px 0 0;background:rgba(0,0,0,.7);color:#c9ccd1;font-size:13px;cursor:move;user-select:none';
  box.append(grip);
  // "hide bar" only hides it, and this tab beside the grip brings it back.
  const barTab = document.createElement('div'); barTab.textContent = 'show bar'; barTab.title = 'bring the sync controls back';
  barTab.style.cssText = 'position:absolute;left:92px;top:-24px;padding:2px 10px;border-radius:7px 7px 0 0;background:rgba(0,0,0,.7);color:#c8f0cf;font-size:13px;cursor:pointer;user-select:none;display:none';
  barTab.onmousedown = e => { e.preventDefault(); e.stopPropagation(); bar.style.display = 'inline-flex'; barTab.style.display = 'none'; };
  box.append(barTab);
  grip.onmousedown = e => {
    e.preventDefault(); e.stopPropagation();
    const r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    Object.assign(box.style, { transform: 'none', bottom: 'auto', left: r.left + 'px', top: r.top + 'px' });
    const move = ev => { box.style.left = (ev.clientX - dx) + 'px'; box.style.top = (ev.clientY - dy) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', move, true); document.removeEventListener('mouseup', up, true); };
    document.addEventListener('mousemove', move, true); document.addEventListener('mouseup', up, true);
  };
  const pop = document.createElement('div'); pop.id = 'wp-pop';
  pop.style.cssText = 'position:fixed;z-index:2147483647;max-width:360px;padding:9px 12px;border-radius:8px;background:rgba(17,19,23,.97);color:#e8eaed;font-size:14px;line-height:1.45;pointer-events:none;box-shadow:0 6px 22px rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.12);display:none;text-align:left';
  // In true fullscreen only the fullscreen element's subtree renders, so live inside it.
  const mount = () => { const host = document.fullscreenElement || document.webkitFullscreenElement || document.body; if (box.parentNode !== host) host.appendChild(box); if (pop.parentNode !== host) host.appendChild(pop); };
  mount(); document.addEventListener('fullscreenchange', mount); document.addEventListener('webkitfullscreenchange', mount);

  const segFor = t => { const S = window.SUB_SEGMENTS; let s = S[0]; for (const x of S) if (x.at <= t) s = x; return s; };
  const idxAt = ms => { let lo = 0, hi = cues.length - 1, best = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].start <= ms) { best = m; lo = m + 1; } else hi = m - 1; } return best; };
  const srtTime = () => v.currentTime + segFor(v.currentTime).off;

  let lastIdx = -1, hovering = false;
  const lbl = document.createElement('span');
  function label() { const s = segFor(v.currentTime); lbl.textContent = `off ${s.off.toFixed(1)}s @${Math.round(s.at)}s`; }
  function syncTo(i) { i = Math.max(0, Math.min(cues.length - 1, i)); segFor(v.currentTime).off = +(cues[i].start / 1000 - v.currentTime).toFixed(2); lastIdx = -1; label(); draw(); }
  window.wpSync = n => syncTo(n - 1);
  window.wpCut = () => { const s = segFor(v.currentTime); const seg = { at: +v.currentTime.toFixed(1), off: s.off }; window.SUB_SEGMENTS.push(seg); window.SUB_SEGMENTS.sort((a, b) => a.at - b.at); label(); return seg; };

  function draw() {
    const cur = idxAt(srtTime() * 1000);
    while (strip.firstChild) strip.removeChild(strip.firstChild);
    let centerEl = null;
    for (let i = cur - RADIUS; i <= cur + RADIUS; i++) {
      if (i < 0 || i >= cues.length) continue;
      const d = Math.abs(i - cur), isCur = d === 0;
      const el = document.createElement('span');
      el.textContent = cues[i].text;
      el.style.cssText = 'cursor:pointer;padding:2px 6px;border-radius:6px;transition:opacity .15s;' +
        `font-size:${isCur ? 27 : 18}px;color:${isCur ? '#7fd7ff' : '#9fc4d6'};opacity:${Math.max(0.22, 1 - d * 0.22)};` +
        (isCur ? 'font-weight:600;text-shadow:0 2px 4px #000;' : '');
      el.title = 'click: this is the line I hear now';
      // mousedown, not click: the strip redraws on a timer and a click needs both press and
      // release on the same element, so clicks were being lost mid-rebuild.
      el.onmousedown = ev => { ev.preventDefault(); ev.stopPropagation(); syncTo(i); };
      strip.appendChild(el);
      if (i < cur + RADIUS) { const sep = document.createElement('span'); sep.textContent = '·'; sep.style.cssText = 'color:#4a5158;font-size:14px'; strip.appendChild(sep); }
      if (isCur) centerEl = el;
    }
    if (centerEl) centerEl.scrollIntoView({ inline: 'center', block: 'nearest' });
    const c = cues[cur];
    enLine.textContent = c && c.en ? c.en : '';
    enLine.style.visibility = c && c.en ? 'visible' : 'hidden';
    lastIdx = cur;
  }
  strip.addEventListener('mouseenter', () => { hovering = true; });   // freeze while picking/reading
  strip.addEventListener('mouseleave', () => { hovering = false; });
  clearInterval(window.__wpTimer);
  window.__wpTimer = setInterval(() => { mount(); if (hovering) return; const cur = idxAt(srtTime() * 1000); if (cur !== lastIdx) draw(); }, 120);

  // Bind BOTH mousedown and click. A player that swallows one still leaves the other, and the
  // 300 ms lockout stops a press firing the handler twice.
  const mkb = (t2, fn, style) => {
    const b = document.createElement('button'); b.textContent = t2;
    b.style.cssText = (style || 'border:1px solid #5a5f68;background:#22252b;color:#e8eaed') + ';cursor:pointer;border-radius:6px;padding:5px 10px;font-size:14px';
    let t = -1e9;
    const go = e => { e.preventDefault(); e.stopPropagation(); if (performance.now() - t < 300) return; t = performance.now(); fn(); };
    b.onmousedown = go; b.onclick = go; return b;
  };
  const nudge = d => () => { segFor(v.currentTime).off = +(segFor(v.currentTime).off + d).toFixed(2); label(); draw(); };
  // One press = one cue. That is a second or two, so when the stream is tens of seconds out it
  // looks like nothing happened — the console line is there to show the press did land.
  window.wpStep = d => { const n = idxAt(srtTime() * 1000) + d; syncTo(n); console.log(`[wp] cue ${n + 1}/${cues.length} · off ${segFor(v.currentTime).off.toFixed(2)}s · ${cues[Math.max(0, Math.min(cues.length - 1, n))].text}`); };
  bar.append(mkb('◀ earlier line', () => window.wpStep(-1)), mkb('−0.5s', nudge(-0.5)), lbl, mkb('+0.5s', nudge(0.5)),
    mkb('later line ▶', () => window.wpStep(1)),
    mkb('✂ cut here', () => window.wpCut(), 'border:1px solid #b06fe0;background:#2b2233;color:#e3d4f5'),
    mkb('✓ hide bar', () => { bar.style.display = 'none'; barTab.style.display = 'block'; }, 'border:1px solid #3fae4f;background:#1e3d24;color:#c8f0cf'));
  label(); draw();

  // ---- hover dictionary ----
  const isCJK = ch => { if (!ch) return false; const c = ch.codePointAt(0); return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff); };
  const tone = s => ({ '1': '#e15a5a', '2': '#e6a13a', '3': '#3fae4f', '4': '#5a8fe1', '5': '#b06fe0', '6': '#9aa0a6' }[(s || '').trim().slice(-1)] || '#c9ccd1');
  const fwd = (d, t, i) => { const m = Math.min(MAX_WORD, t.length - i); for (let n = m; n >= 1; n--) { const w = t.substr(i, n); if (d[w]) return { word: w, entries: d[w] }; } return null; };
  (async () => {
    let D; try { D = (await (await fetch(DICT_URL)).json()).entries; } catch (e) { return console.warn('[wp] dictionary failed', e); }
    console.log('[wp] dictionary ready — hover any phrase; press r for pinyin.');
    let mode = localStorage.getItem('canto-dict-reading') === 'py' ? 'py' : 'jy', last = null;
    // Pinyin shows tone marks (jiàn dié) instead of digits (jian4 die2). Jyutping keeps its digits,
    // which are its standard notation. The colour still comes from the digit. Same logic as
    // browser-dictionary/dict-core.js, which carries the tests.
    const MARKS = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', 'ü': 'ǖǘǚǜ', A: 'ĀÁǍÀ', E: 'ĒÉĚÈ', I: 'ĪÍǏÌ', O: 'ŌÓǑÒ', U: 'ŪÚǓÙ', 'Ü': 'ǕǗǙǛ', n: ['n\u0304', 'ń', 'ň', 'ǹ'], m: ['m\u0304', 'ḿ', 'm\u030C', 'm\u0300'], N: ['N\u0304', 'Ń', 'Ň', 'Ǹ'], M: ['M\u0304', 'Ḿ', 'M\u030C', 'M\u0300'] };
    const vowelIndex = s => { const l = s.toLowerCase(); for (const v of 'aoe') { const i = l.indexOf(v); if (i >= 0) return i; } let k = -1; for (let j = 0; j < l.length; j++) if ('iuü'.includes(l[j])) k = j; if (k < 0) { const n = l.indexOf('n'), m = l.indexOf('m'); k = n < 0 ? m : m < 0 ? n : Math.min(n, m); } return k; };
    // CC-CEDICT writes ü as "u:" and CC-Canto often as "v" (nv3, lv4). Convert only inside a toned
    // syllable, so a bare "V" (V領) stays a V. A piece with no letters is a number (雙11) and keeps its
    // digits. Syllabic nasals (唔 n2, 呣 m2) take the mark on the n or m.
    const accent = sy => { const o = (sy || '').trim(), dg = o.charAt(o.length - 1); if (!o || dg < '0' || dg > '9') return o; const s = o.slice(0, -1).split('u:').join('ü').split('U:').join('Ü').split('v').join('ü').split('V').join('Ü'), t = +dg; if (![...s].some(c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === 'ü' || c === 'Ü')) return o; if (t < 1 || t > 4) return s; const i = vowelIndex(s), mk = i < 0 ? null : MARKS[s.charAt(i)]; return mk ? s.slice(0, i) + mk[t - 1] + s.slice(i + 1) : o; };
    // Readings are space-separated, but CC-Canto glues some syllables together (yi1ju4) and leaves
    // punctuation on others (da3,). Cutting after each tone digit gives every syllable its own mark
    // and colour.
    const syllables = rd => { const out = []; for (const tok of (rd || '').split(' ')) { let cur = ''; for (let i = 0; i < tok.length; i++) { cur += tok[i]; const dg = tok[i] >= '0' && tok[i] <= '9', nx = tok[i + 1] >= '0' && tok[i + 1] <= '9'; if (dg && !nx) { out.push(cur); cur = ''; } } if (cur) out.push(cur); } return out; };
    // About 14% of headwords have pinyin and no jyutping, and the old fallback printed that Mandarin
    // under the "jyutping" label. Use the word's own reading, else build it per character, else show
    // the other language and say which it is.
    const compose = (word, want) => { const out = []; for (const ch of word) { const e = D[ch] && D[ch][0], v = e && (e[want] || '').trim(); if (!v) return ''; out.push(syllables(v)[0]); } return out.join(' '); };
    const readingFor = (word, e) => { const want = mode === 'py' ? 'py' : 'jy', other = want === 'py' ? 'jy' : 'py'; const own = (e[want] || '').trim(); if (own) return { text: own, isPinyin: want === 'py' }; const c = compose(word, want); if (c) return { text: c, isPinyin: want === 'py', composed: true }; return { text: (e[other] || '').trim(), isPinyin: other === 'py', wrongLang: true }; };
    // DOM nodes, not innerHTML: sites with a Trusted Types policy reject innerHTML outright.
    const render = m => {
      while (pop.firstChild) pop.removeChild(pop.firstChild);
      const head = document.createElement('div'); head.textContent = m.word;
      head.style.cssText = 'font-size:22px;font-weight:700;margin-bottom:3px'; pop.appendChild(head);
      for (const e of m.entries.slice(0, 5)) {
        const row = document.createElement('div'); row.style.margin = '3px 0';
        const r = readingFor(m.word, e);
        if (r.text) { for (const syl of syllables(r.text)) { const b = document.createElement('b'); b.textContent = (r.isPinyin ? accent(syl) : syl) + ' '; b.style.color = tone(syl); row.appendChild(b); } }
        else { const b = document.createElement('b'); b.textContent = '· '; row.appendChild(b); }
        if (r.text && (r.wrongLang || r.composed)) { const n = document.createElement('span'); n.textContent = r.wrongLang ? (r.isPinyin ? '(pinyin, no jyutping) ' : '(jyutping, no pinyin) ') : '(per character) '; n.style.color = '#7b8087'; row.appendChild(n); }
        const d2 = document.createElement('span'); d2.textContent = e.d.slice(0, 4).join('; '); d2.style.color = '#c9ccd1';
        row.appendChild(d2); pop.appendChild(row);
      }
      const foot = document.createElement('div'); foot.textContent = (mode === 'py' ? 'pinyin' : 'jyutping') + ' · press r';
      foot.style.cssText = 'margin-top:5px;font-size:11px;color:#7b8087'; pop.appendChild(foot);
      pop.style.display = 'block';
    };
    const place = (x, y) => { const w = pop.offsetWidth, h = pop.offsetHeight; let nx = x + 14, ny = y + 14; if (nx + w > innerWidth) nx = x - w - 14; if (ny + h > innerHeight) ny = y - h - 14; pop.style.left = Math.max(4, nx) + 'px'; pop.style.top = Math.max(4, ny) + 'px'; };
    const hide = () => { pop.style.display = 'none'; last = null; };
    const caret = (x, y) => { if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r && { node: r.startContainer, off: r.startOffset }; } if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p && { node: p.offsetNode, off: p.offset }; } return null; };
    // caret() gives an INSERTION POINT between characters, so hovering the right half of a
    // character returns the offset AFTER it and we looked up its neighbour. Pick the character
    // whose own box contains the cursor.
    const hitChar = (node, off, x) => { const len = (node.nodeValue || '').length, r = document.createRange(); for (const i of [off - 1, off]) { if (i < 0 || i >= len) continue; r.setStart(node, i); r.setEnd(node, i + 1); const b = r.getBoundingClientRect(); if (x >= b.left && x <= b.right) return i; } return Math.min(off, len - 1); };
    strip.addEventListener('mousemove', e => { const c = caret(e.clientX, e.clientY); if (!c || !c.node || c.node.nodeType !== 3) return hide(); const t = c.node.nodeValue || ''; const i = hitChar(c.node, c.off, e.clientX); if (!isCJK(t.charAt(i))) return hide(); const m = fwd(D, t, i); if (!m) return hide(); if (!last || last.word !== m.word) { last = m; render(m); } place(e.clientX, e.clientY); });
    strip.addEventListener('mouseleave', hide);
    document.addEventListener('keydown', e => { if (e.key === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) { mode = mode === 'py' ? 'jy' : 'py'; localStorage.setItem('canto-dict-reading', mode); if (last) render(last); } });
  })();

  // ---- optional English line ----
  if (KEY === 'YOUR_GEMINI_API_KEY') { console.log('[wp] no KEY — 口語 + dictionary only.'); return; }
  const tr = async texts => { const pr = 'Translate each Hong Kong colloquial-Cantonese subtitle to natural English (auto-transcribed; may have ASR errors — infer meaning). Return ONLY a JSON array of {"i":int,"en":string} for every input.\n\n' + JSON.stringify(texts.map((t, i) => ({ i, zh: t }))); for (let a = 0; a < 2; a++) { try { const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: pr }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: 8192 } }) }); const j = await r.json(); const arr = JSON.parse(j.candidates[0].content.parts[0].text); const o = texts.map(() => ''); arr.forEach(x => { if (x.i >= 0 && x.i < o.length) o[x.i] = x.en; }); return o; } catch (e) { if (a) return texts.map(() => ''); } } };
  const st = []; for (let i = 0; i < cues.length; i += BATCH) st.push(i); let n = 0;
  for (let k = 0; k < st.length; k += CONC) await Promise.all(st.slice(k, k + CONC).map(async s => { const e = await tr(cues.slice(s, s + BATCH).map(c => c.text)); e.forEach((t, j) => cues[s + j].en = t); n += Math.min(BATCH, cues.length - s); console.log('[wp] translated', n, '/', cues.length); }));
  draw(); console.log('[wp] English ready.');
})();
