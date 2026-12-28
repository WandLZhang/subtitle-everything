// browser-dictionary — the hover-dictionary engine. Loaded as a plain content script (no modules), so it
// hangs one object, `BrowserDict`, off globalThis; content.js drives it. Also exports for the Node test.
//
// Ported from hkanime-w-cantocaption/dict.js (segmentation + popup) plus the two fixes the web
// tools never got: tone marks (mobile-audio Pinyin.kt) and readingFor (mobile-audio Dict.kt).
(function () {
  'use strict';

  const DICT_URL = 'https://wandlzhang.github.io/subtitle-everything/canto-dict.min.json';
  const MAX_WORD = 8;                                   // longest word to try (chars)

  // ---------------------------------- pure helpers ----------------------------------

  function isCJK(ch) {
    if (!ch) return false;
    const c = ch.codePointAt(0);
    return (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x2ffff);
  }

  function toneColor(syllable) {                        // colour by trailing tone digit
    const m = { '1': '#e15a5a', '2': '#e6a13a', '3': '#3fae4f', '4': '#5a8fe1', '5': '#b06fe0', '6': '#9aa0a6' };
    return m[(syllable || '').trim().slice(-1)] || '#c9ccd1';
  }

  function fwdMatch(dict, text, i) {                    // forward-maximal-match at index i
    const max = Math.min(MAX_WORD, text.length - i);
    for (let n = max; n >= 1; n--) {
      const w = text.substr(i, n);
      if (dict[w]) return { word: w, entries: dict[w] };
    }
    return null;
  }

  // Tone marks. Jyutping is deliberately left as digits — that IS its standard notation; it has no
  // diacritic convention, and Cantonese's six tones don't map onto the four pinyin marks.
  // The nasal rows are arrays because n̄ and the m marks are a base letter plus a combining mark.
  // That's two code points, which charAt() would split.
  const MARKS = {
    a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', 'ü': 'ǖǘǚǜ',
    A: 'ĀÁǍÀ', E: 'ĒÉĚÈ', I: 'ĪÍǏÌ', O: 'ŌÓǑÒ', U: 'ŪÚǓÙ', 'Ü': 'ǕǗǙǛ',
    n: ['n\u0304', 'ń', 'ň', 'ǹ'], m: ['m\u0304', 'ḿ', 'm\u030C', 'm\u0300'],
    N: ['N\u0304', 'Ń', 'Ň', 'Ǹ'], M: ['M\u0304', 'Ḿ', 'M\u030C', 'M\u0300'],
  };

  // Where the mark goes: 'a' wins, else 'o'/'e', else the last of i/u/ü (so "iu"->u, "ui"->i).
  // A syllable with no vowel is a syllabic nasal (唔 n2, 呣 m2, 嗯 ng2), and the mark goes on the n or m.
  function vowelIndex(s) {
    const l = s.toLowerCase();
    let i = l.indexOf('a'); if (i >= 0) return i;
    i = l.indexOf('o'); if (i >= 0) return i;
    i = l.indexOf('e'); if (i >= 0) return i;
    let last = -1;
    for (let k = 0; k < l.length; k++) if (l[k] === 'i' || l[k] === 'u' || l[k] === 'ü') last = k;
    if (last >= 0) return last;
    const n = l.indexOf('n'), m = l.indexOf('m');
    return n < 0 ? m : m < 0 ? n : Math.min(n, m);
  }

  /** "hao3" -> "hǎo", "lu:4" and "lv4" -> "lǜ", "n2" -> "ń", "de5" -> "de". Anything else passes through. */
  function accent(syllable) {
    const orig = (syllable || '').trim();
    const last = orig.charAt(orig.length - 1);
    if (!orig || last < '0' || last > '9') return orig;   // no tone digit: a letter, a word, punctuation
    // CC-CEDICT writes ü as "u:" and CC-Canto often as "v" (nv3, lv4). Converting only inside a toned
    // syllable keeps a bare "V" (V領) a V.
    const s = orig.slice(0, -1).split('u:').join('ü').split('U:').join('Ü').split('v').join('ü').split('V').join('Ü');
    const isLetter = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === 'ü' || c === 'Ü';
    if (![...s].some(isLetter)) return orig;              // a number such as 雙11 keeps its digits
    const t = +last;
    if (t < 1 || t > 4) return s;                         // 5 / 0 = neutral, no mark
    const i = vowelIndex(s);
    const row = i < 0 ? null : MARKS[s.charAt(i)];
    if (!row) return orig;
    return s.slice(0, i) + row[t - 1] + s.slice(i + 1);
  }

  // Readings are space-separated, but CC-Canto glues some syllables together ("yi1ju4") and leaves
  // punctuation on others ("da3,"). Cutting after each tone digit gives every syllable its own mark
  // and colour.
  function syllables(reading) {
    const out = [];
    const isDigit = c => c >= '0' && c <= '9';
    for (const tok of (reading || '').split(' ')) {
      let cur = '';
      for (let i = 0; i < tok.length; i++) {
        cur += tok[i];
        if (isDigit(tok[i]) && !(i + 1 < tok.length && isDigit(tok[i + 1]))) { out.push(cur); cur = ''; }
      }
      if (cur) out.push(cur);
    }
    return out;
  }

  function accentAll(reading) {
    return syllables(reading).map(accent).join(' ');
  }

  /**
   * About 14% of headwords carry pinyin but NO jyutping (曱甴, 佛珠 …). Blindly falling back to `py`
   * printed the MANDARIN reading tone-coloured and indistinguishable from jyutping. So: use the
   * word's own reading, else compose it per character (佛 fat6 + 珠 zyu1 -> "fat6 zyu1"), else fall
   * back to the other language flagged, so the popup can say which it is.
   */
  function compose(dict, word, want) {
    const out = [];
    for (const ch of word) {
      const e = dict[ch] && dict[ch][0];
      const v = e && (e[want] || '').trim();
      if (!v) return '';
      out.push(syllables(v)[0]);                         // one character = one syllable
    }
    return out.join(' ');
  }

  /** -> { text, isPinyin, composed, wrongLang }. `mode` is 'jy' or 'py'. */
  function readingFor(dict, word, entry, mode) {
    const want = mode === 'py' ? 'py' : 'jy';
    const other = want === 'py' ? 'jy' : 'py';
    const own = ((entry && entry[want]) || '').trim();
    if (own) return { text: own, isPinyin: want === 'py', composed: false, wrongLang: false };
    const c = compose(dict, word, want);
    if (c) return { text: c, isPinyin: want === 'py', composed: true, wrongLang: false };
    return { text: ((entry && entry[other]) || '').trim(), isPinyin: other === 'py', composed: false, wrongLang: true };
  }

  /**
   * One hover's worth of dictionary result. Runs in the service worker, which owns the only copy of
   * the dictionary; the payload has to stay small because it crosses a message boundary.
   *
   * `chars` carries the per-character entries for just this word, so readingFor() can still compose
   * a missing reading (佛 fat6 + 珠 zyu1) on the other side without shipping 143k headwords.
   */
  function lookupIn(dict, text) {
    const m = fwdMatch(dict, text, 0);
    if (!m) return null;
    const chars = {};
    for (const ch of m.word) if (dict[ch]) chars[ch] = dict[ch];
    return { word: m.word, entries: m.entries, chars };
  }

  /** Extract the sentence containing `index` from a text node, capped sensibly for long paragraphs. */
  function extractSentence(text, index) {
    const s = String(text || '');
    if (!s.trim()) return '';
    const idx = Math.max(0, Math.min(s.length - 1, index || 0));
    const stops = '。！？!?\n';
    let start = idx;
    while (start > 0 && !stops.includes(s.charAt(start - 1))) start--;
    let end = idx + 1;
    while (end < s.length && !stops.includes(s.charAt(end))) end++;
    if (end < s.length && s.charAt(end) !== '\n') end++;
    let out = s.slice(start, end).trim();
    if (out.length > 180) {
      const rel = idx - start;
      const a = Math.max(0, rel - 80);
      const b = Math.min(out.length, a + 160);
      out = out.slice(a, b).trim();
    }
    return out;
  }

  // ---------------------------------- browser ----------------------------------
  // Defined unconditionally, exported at the bottom, so the Node test can drive attach() against a
  // fake document. Nothing here touches a real DOM or the network until attach() is called.

  const FONT = '"Chiron Hei HK","PingFang HK","Noto Sans HK","Microsoft JhengHei",sans-serif';

  /**
   * Bind the hover dictionary to a document. Safe to call repeatedly — call it on a timer if you
   * like; it re-arms only when the document has actually been rewritten underneath it.
   *
   * The guard hangs off the BODY, not the document. document.open()/write() — which is how VSCode
   * fills a webview — unregisters every listener on the document but REUSES the Document object,
   * so a flag on the document survives the very event it is supposed to detect, and the frame is
   * then skipped forever. A rewrite always builds a fresh body, so keying on the body makes the
   * rewrite self-evident and the re-attach automatic.
   *
   * opts.getMode() -> 'jy' | 'py'    opts.setMode(m)     (both optional; defaults to jyutping)
   * opts.isEnabled() -> boolean                          (optional; defaults to always on)
   * opts.lookup(text) -> Promise<{word, entries, chars} | null>
   *
   * lookup is injected rather than done here, because this code frequently runs inside a document
   * whose CSP forbids the network. See content.js.
   */
  function attach(doc, opts) {
    if (!doc) return;
    const body = doc.body;
    if (!body || body.__browserDict) return;
    body.__browserDict = true;
    if (doc.__bdOff) { try { doc.__bdOff(); } catch (e) {} }   // drop the previous generation
    const o = opts || {};
    const getMode = o.getMode || (() => 'jy');
    const setMode = o.setMode || (() => {});
    const isEnabled = o.isEnabled || (() => true);
    const lookup = o.lookup || (() => Promise.resolve(null));
    const saveWord = typeof o.saveWord === 'function' ? o.saveWord : null;

    let pop = null, last = null, pending = 0, pinned = false, hideTimer = null, saveBtn = null;

    function mountTarget() {
      return doc.fullscreenElement || doc.webkitFullscreenElement || doc.body || doc.documentElement;
    }

    function ensurePop() {
      const host = mountTarget();
      if (!pop || !pop.isConnected) {
        pop = doc.createElement('div');
        pop.id = 'bd-pop';
        pop.style.cssText = 'position:fixed;z-index:2147483647;max-width:360px;padding:10px 13px;' +
          'border-radius:12px;background:rgba(17,19,23,.96);color:#e8eaed;font-size:14px;line-height:1.45;' +
          'pointer-events:' + (saveWord ? 'auto' : 'none') + ';box-shadow:0 10px 28px rgba(0,0,0,.55);' +
          'border:0;display:none;text-align:left;font-family:' + FONT;
        if (pop.addEventListener) {
          pop.addEventListener('mouseenter', () => { clearTimeout(hideTimer); });
          pop.addEventListener('mouseleave', () => { if (!pinned) scheduleHide(); });
        }
      }
      if (host && pop.parentNode !== host) host.appendChild(pop);
      return pop;
    }

    function contextFor(node, index) {
      const parent = node && (node.parentElement || node.parentNode);
      const tagged = parent && typeof parent.closest === 'function' ? parent.closest('[data-bd-sentence]') : null;
      const mode = getMode();
      const attrLang = tagged && tagged.getAttribute('data-bd-lang');
      const language = attrLang === 'mandarin' || attrLang === 'cantonese'
        ? attrLang
        : (mode === 'py' ? 'mandarin' : 'cantonese');
      const sentence = (tagged && tagged.getAttribute('data-bd-sentence'))
        || extractSentence((node && node.nodeValue) || '', index);
      const translation = (tagged && tagged.getAttribute('data-bd-translation')) || '';
      const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
      const sourceUrl = (win && win.location && win.location.href) || '';
      const sourceTitle = doc.title || '';
      return { language, sentence, translation, sourceUrl, sourceTitle };
    }

    function setBtnState(btn, label, tone) {
      if (!btn) return;
      btn.textContent = label;
      if (tone === 'ok') {
        btn.style.background = 'rgba(108,208,127,.20)';
        btn.style.color = '#6cd07f';
      } else if (tone === 'err') {
        btn.style.background = 'rgba(242,128,122,.20)';
        btn.style.color = '#f2807a';
      } else {
        btn.style.background = 'rgba(127,215,255,.18)';
        btn.style.color = '#7fd7ff';
      }
    }

    async function triggerSave(m, btn) {
      if (!saveWord || !m) return;
      const ctx = m.ctx || {};
      const payload = {
        word: m.word,
        language: ctx.language || (getMode() === 'py' ? 'mandarin' : 'cantonese'),
        sentence: ctx.sentence || '',
        translation: ctx.translation || '',
        sourceUrl: ctx.sourceUrl || '',
        sourceTitle: ctx.sourceTitle || '',
      };
      setBtnState(btn, 'Saving…', 'idle');
      try {
        const res = await saveWord(payload);
        if (res && res.ok) {
          setBtnState(btn, res.created === false ? 'Updated ✓' : 'Saved ✓', 'ok');
        } else {
          setBtnState(btn, (res && res.error) || 'Failed', 'err');
        }
      } catch (e) {
        setBtnState(btn, 'Failed', 'err');
      }
    }

    // Built from DOM nodes rather than innerHTML: sites with a Trusted Types policy (YouTube, and
    // VSCode webviews) refuse innerHTML assignment outright and the popup silently dies.
    function render(m) {
      const p = ensurePop();
      const mode = getMode();
      while (p.firstChild) p.removeChild(p.firstChild);

      const head = doc.createElement('div');
      head.textContent = m.word;
      head.style.cssText = 'font-size:22px;font-weight:700;margin-bottom:3px';
      p.appendChild(head);

      for (const e of m.entries.slice(0, 5)) {
        const row = doc.createElement('div');
        row.style.margin = '3px 0';
        const r = readingFor(m.chars || {}, m.word, e, mode);
        for (const syl of syllables(r.text)) {
          const b = doc.createElement('b');
          b.textContent = (r.isPinyin ? accent(syl) : syl) + ' ';
          b.style.color = toneColor(syl);
          row.appendChild(b);
        }
        if (r.wrongLang || r.composed) {
          const note = doc.createElement('span');
          note.textContent = r.wrongLang
            ? (r.isPinyin ? '(pinyin — no jyutping) ' : '(jyutping — no pinyin) ')
            : '(per character) ';
          note.style.color = '#7b8087';
          row.appendChild(note);
        }
        const d = doc.createElement('span');
        d.textContent = e.d.slice(0, 4).join('; ');
        d.style.color = '#c9ccd1';
        row.appendChild(d);
        p.appendChild(row);
      }

      const foot = doc.createElement('div');
      foot.style.cssText = 'margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;color:#7b8087';
      const hint = doc.createElement('span');
      hint.textContent = (mode === 'py' ? 'pinyin' : 'jyutping') + (saveWord ? ' · r switch · a save' : ' · press r to switch');
      foot.appendChild(hint);

      saveBtn = null;
      if (saveWord) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.style.cssText = 'border:0;border-radius:999px;padding:4px 10px;font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.2;font-family:' + FONT;
        setBtnState(btn, '+ Convo Live', 'idle');
        btn.addEventListener('click', ev => {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (ev && ev.stopPropagation) ev.stopPropagation();
          void triggerSave(m, btn);
        });
        saveBtn = btn;
        foot.appendChild(btn);
      }

      p.appendChild(foot);
      p.style.pointerEvents = (saveWord || pinned) ? 'auto' : 'none';
      p.style.display = 'block';
    }

    function place(x, y) {
      const p = ensurePop();
      const w = p.offsetWidth, h = p.offsetHeight, pad = 10;
      const vw = (doc.defaultView || window).innerWidth, vh = (doc.defaultView || window).innerHeight;
      let nx = x + pad, ny = y + pad;
      if (nx + w > vw) nx = x - w - pad;
      if (ny + h > vh) ny = y - h - pad;
      p.style.left = Math.max(4, nx) + 'px';
      p.style.top = Math.max(4, ny) + 'px';
    }

    function hide() {
      clearTimeout(hideTimer);
      pinned = false;
      if (pop) pop.style.display = 'none';
      last = null;
      saveBtn = null;
    }

    function scheduleHide() {
      clearTimeout(hideTimer);
      if (!saveWord) return hide();
      hideTimer = setTimeout(() => { if (!pinned) hide(); }, 220);
    }

    function caret(x, y) {                               // Chrome vs Firefox
      if (doc.caretRangeFromPoint) { const r = doc.caretRangeFromPoint(x, y); return r && { node: r.startContainer, off: r.startOffset }; }
      if (doc.caretPositionFromPoint) { const p = doc.caretPositionFromPoint(x, y); return p && { node: p.offsetNode, off: p.offset }; }
      return null;
    }

    // caret() gives an INSERTION POINT between characters, so hovering the right half of a
    // character returns the offset AFTER it and we looked up its neighbour. Pick the character
    // whose own box contains the cursor.
    function hitChar(node, off, x) {
      const len = (node.nodeValue || '').length, r = doc.createRange();
      for (const i of [off - 1, off]) {
        if (i < 0 || i >= len) continue;
        r.setStart(node, i); r.setEnd(node, i + 1);
        const b = r.getBoundingClientRect();
        if (x >= b.left && x <= b.right) return i;
      }
      return Math.min(off, len - 1);
    }

    function onMove(ev) {
      if (!isEnabled()) return hide();
      if (pinned) return;
      if (pop && ev.target && typeof pop.contains === 'function' && pop.contains(ev.target)) {
        clearTimeout(hideTimer);
        return;
      }
      const c = caret(ev.clientX, ev.clientY);
      if (!c || !c.node || c.node.nodeType !== 3) return scheduleHide();
      const text = c.node.nodeValue || '';
      const i = hitChar(c.node, c.off, ev.clientX);
      if (!isCJK(text.charAt(i))) return scheduleHide();
      clearTimeout(hideTimer);
      const slice = text.substr(i, MAX_WORD);
      const x = ev.clientX, y = ev.clientY;
      if (last && last.slice === slice) {
        last.ctx = contextFor(c.node, i);
        return place(x, y);   // same word, just follow the cursor
      }
      const ctx = contextFor(c.node, i);
      const token = ++pending;
      lookup(slice).then(m => {
        if (token !== pending) return;                        // a newer hover already won
        if (!m) return hide();
        m.slice = slice;
        m.ctx = ctx;
        last = m;
        render(m);
        place(x, y);
      });
    }

    function onClick(ev) {
      if (!isEnabled()) return;
      if (pop && ev.target && typeof pop.contains === 'function' && pop.contains(ev.target)) return;
      if (pinned) {
        hide();
        return;
      }
      if (saveWord && last && pop && pop.style.display === 'block') {
        const c = caret(ev.clientX, ev.clientY);
        if (c && c.node && c.node.nodeType === 3) {
          const text = c.node.nodeValue || '';
          const i = hitChar(c.node, c.off, ev.clientX);
          if (isCJK(text.charAt(i))) {
            clearTimeout(hideTimer);
            pinned = true;
            pop.style.pointerEvents = 'auto';
          }
        }
      }
    }

    function onKey(ev) {
      if (!isEnabled()) return;
      if (ev.key === 'Escape' && pinned) { hide(); return; }
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      // never steal keys from somewhere the user is typing — this runs on every page, all day
      const t = ev.target, tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
      if (ev.key === 'r') {
        setMode(getMode() === 'py' ? 'jy' : 'py');
        if (last) render(last);
      } else if (ev.key === 'a' && saveWord && last && pop && pop.style.display === 'block') {
        if (ev.preventDefault) ev.preventDefault();
        void triggerSave(last, saveBtn);
      }
    }

    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('mouseleave', scheduleHide, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey, true);

    // Named so a re-attach can drop them. After a document.write they are already dead, but a
    // single-page app that swaps <body> without a rewrite would otherwise stack duplicates.
    doc.__bdOff = () => {
      clearTimeout(hideTimer);
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('mouseleave', scheduleHide, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('keydown', onKey, true);
    };
  }

  const API = { attach, lookupIn, extractSentence, isCJK, toneColor, fwdMatch, accent, accentAll, syllables, readingFor, MAX_WORD, DICT_URL };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else globalThis.BrowserDict = API;
})();
