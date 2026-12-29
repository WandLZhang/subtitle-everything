// Node logic test for dict-core.js. Run: node dict-core.test.js
// Covers the three helpers inherited from hkanime-w-cantocaption/dict.js plus the two ported from
// the Android app: tone marks (Pinyin.kt) and the reading fallback chain (Dict.kt).
const assert = require('assert');
const { isCJK, toneColor, fwdMatch, accent, accentAll, syllables, readingFor, attach, lookupIn, extractSentence } = require('./dict-core.js');

// ---- isCJK ----
assert.strictEqual(isCJK('喜'), true, '喜 is CJK');
assert.strictEqual(isCJK('係'), true, '係 is CJK');
assert.strictEqual(isCJK('曱'), true, '曱 is CJK');
assert.strictEqual(isCJK('a'), false, 'latin not CJK');
assert.strictEqual(isCJK('3'), false, 'digit not CJK');
assert.strictEqual(isCJK(' '), false, 'space not CJK');
assert.strictEqual(isCJK(''), false, 'empty not CJK');

// ---- toneColor (by trailing tone digit; jyutping 1-6, pinyin 1-5) ----
assert.strictEqual(toneColor('fun1'), '#e15a5a', 'tone 1');
assert.strictEqual(toneColor('zo2'), '#e6a13a', 'tone 2');
assert.strictEqual(toneColor('hai6'), '#9aa0a6', 'tone 6');
assert.strictEqual(toneColor('xi3'), '#3fae4f', 'pinyin tone 3');
assert.strictEqual(toneColor('lo'), '#c9ccd1', 'no digit -> default');

// ---- forward-maximal-match (longest hit wins) ----
const dict = {
  '喜': [{ py: 'xi3', jy: 'hei2', d: ['to like'] }],
  '喜歡': [{ py: 'xi3 huan5', jy: 'hei2 fun1', d: ['to like'] }],
  '係': [{ py: 'xi4', jy: 'hai6', d: ['(Cantonese) to be'] }],
};
assert.strictEqual(fwdMatch(dict, '我喜歡你', 1).word, '喜歡', 'longest match 喜歡 over 喜');
assert.strictEqual(fwdMatch(dict, '我喜歡你', 1).entries[0].jy, 'hei2 fun1', 'returns entries');
assert.strictEqual(fwdMatch(dict, '係', 0).word, '係', 'single-char match at end boundary');
assert.strictEqual(fwdMatch(dict, '我你', 0), null, 'no hit -> null');
assert.strictEqual(fwdMatch(dict, '你喜', 1).word, '喜', 'match at last index');

// ---- accent: tone marks for pinyin ----
assert.strictEqual(accent('ni3'), 'nǐ', 'ni3 -> nǐ');
assert.strictEqual(accent('hao3'), 'hǎo', 'hao3 -> hǎo');
assert.strictEqual(accent('ma1'), 'mā', 'tone 1');
assert.strictEqual(accent('lu:4'), 'lǜ', 'CC-CEDICT u: -> ü');
assert.strictEqual(accent('de5'), 'de', 'neutral tone drops the digit, no mark');
assert.strictEqual(accent('xiu4'), 'xiù', 'iu -> mark on the u');
assert.strictEqual(accent('gui4'), 'guì', 'ui -> mark on the i');
assert.strictEqual(accent('hao'), 'hao', 'already toneless passes through');
assert.strictEqual(accent(''), '', 'empty passes through');
assert.strictEqual(accent('Zhong1'), 'Zhōng', 'capitalised syllable keeps its case');
assert.strictEqual(accentAll('ni3 hao3'), 'nǐ hǎo', 'whole reading');
// CC-Canto writes ü as v in 420 syllables (女 nv3, 律 lv4). A bare V is a letter.
assert.strictEqual(accent('nv3'), 'nǚ', 'v -> ü');
assert.strictEqual(accent('lve4'), 'lüè', 'v -> ü, mark on the e');
assert.strictEqual(accent('Lv3'), 'Lǚ', 'capital L, v -> ü');
assert.strictEqual(accent('V'), 'V', 'a bare V stays a V');
// Numbers in a reading (雙11) keep their digits instead of losing the last one.
assert.strictEqual(accent('11'), '11', 'a number keeps its digits');
// Syllabic nasals take the mark on the n or m (唔 n2 in 556 CC-Canto syllables, 呣 m2).
assert.strictEqual(accent('n2'), 'ń', 'n2 -> ń');
assert.strictEqual(accent('m2'), 'ḿ', 'm2 -> ḿ');
assert.strictEqual(accent('m4'), 'm\u0300', 'm4 -> m + combining grave');
assert.strictEqual(accent('ng2'), 'ńg', 'ng2 -> ńg');
assert.strictEqual(accent('hm5'), 'hm', 'neutral nasal drops the digit');
// CC-Canto glues 2,479 tokens (yi1ju4) and leaves punctuation on some (da3,).
assert.deepStrictEqual(syllables('yi1ju4 da3,'), ['yi1', 'ju4', 'da3', ','], 'split after each tone digit');
assert.deepStrictEqual(syllables('shuang1 11'), ['shuang1', '11'], 'a multi-digit number stays whole');
assert.deepStrictEqual(syllables('  ni3  hao3 '), ['ni3', 'hao3'], 'extra spaces produce no empty pieces');
assert.strictEqual(accentAll('yi1ju4 wu2'), 'yī jù wú', 'glued reading gets every mark');
// accentAll is pinyin-only. Fed jyutping it silently produces nonsense — tone 3 is not ǒ in a
// six-tone system — which is why render() accents only when readingFor() reports isPinyin.
assert.strictEqual(accentAll('zung1 gwok3'), 'zūng gwǒk', 'jyutping through accentAll is garbage, by construction');

// ---- readingFor: own -> composed -> other language, flagged ----
// 1. the word has its own reading in the mode asked for
const d1 = { '喜歡': [{ py: 'xi3 huan5', jy: 'hei2 fun1', d: [] }] };
let r = readingFor(d1, '喜歡', d1['喜歡'][0], 'jy');
assert.deepStrictEqual([r.text, r.composed, r.wrongLang], ['hei2 fun1', false, false], 'own jyutping');
r = readingFor(d1, '喜歡', d1['喜歡'][0], 'py');
assert.deepStrictEqual([r.text, r.isPinyin], ['xi3 huan5', true], 'own pinyin');

// 2. no jyutping on the word, but every character has one -> compose it (佛 fat6 + 珠 zyu1)
const d2 = {
  '佛珠': [{ py: 'fo2 zhu1', jy: '', d: ['prayer beads'] }],
  '佛': [{ py: 'fo2', jy: 'fat6', d: [] }],
  '珠': [{ py: 'zhu1', jy: 'zyu1', d: [] }],
};
r = readingFor(d2, '佛珠', d2['佛珠'][0], 'jy');
assert.deepStrictEqual([r.text, r.composed, r.wrongLang], ['fat6 zyu1', true, false], 'composed per character');

// 3. no jyutping anywhere -> fall back to pinyin, but SAY it is pinyin.
// This is the 曱甴 bug: the popup used to print the Mandarin reading tone-coloured and label it jyutping.
const d3 = { '曱甴': [{ py: 'yue1 zha2', jy: '', d: ['cockroach'] }] };
r = readingFor(d3, '曱甴', d3['曱甴'][0], 'jy');
assert.strictEqual(r.text, 'yue1 zha2', 'falls back to the pinyin');
assert.strictEqual(r.wrongLang, true, '曱甴 fallback is flagged as the wrong language');
assert.strictEqual(r.isPinyin, true, 'and is known to be pinyin, so it renders with tone marks');

// ---- lookupIn: the worker -> frame payload ----
// Must carry enough for readingFor to compose a missing reading on the other side, and no more:
// the whole dictionary is 143k headwords and this crosses a message boundary on every hover.
const dictFull = {
  '佛珠': [{ py: 'fo2 zhu1', jy: '', d: ['prayer beads'] }],
  '佛': [{ py: 'fo2', jy: 'fat6', d: ['Buddha'] }],
  '珠': [{ py: 'zhu1', jy: 'zyu1', d: ['bead'] }],
  '喜': [{ py: 'xi3', jy: 'hei2', d: ['to like'] }],
};
const hit = lookupIn(dictFull, '佛珠係');
assert.strictEqual(hit.word, '佛珠', 'longest match wins at the hover position');
assert.deepStrictEqual(Object.keys(hit.chars).sort(), ['佛', '珠'], 'ships only this word\'s characters');
assert.ok(!hit.chars['喜'], 'does not ship the rest of the dictionary');
// and the composition still works downstream from just that slice
const composed = readingFor(hit.chars, hit.word, hit.entries[0], 'jy');
assert.deepStrictEqual([composed.text, composed.composed], ['fat6 zyu1', true], 'composes from chars alone');
assert.strictEqual(lookupIn(dictFull, '你好'), null, 'no match -> null');

// ---- attach() must survive a document.open()/write(), which is how VSCode fills a webview ----
// The first shipped version guarded on doc.__browserDict. document.open() unregisters every
// listener but REUSES the Document object, so that flag survived the very event it existed to
// detect and the frame was skipped forever. Model both halves of that semantics here.
function fakeDoc() {
  const mkEl = () => ({ style: {}, children: [], isConnected: true, appendChild(c) { this.children.push(c); return c; } });
  const doc = {
    listeners: [],
    body: mkEl(),
    createElement: mkEl,
    addEventListener(type, fn, cap) { this.listeners.push({ type, fn, cap }); },
    removeEventListener(type, fn, cap) { this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.cap === cap)); },
    // document.open() per spec: drop every listener, install a fresh body, same Document object
    rewrite() { this.listeners = []; this.body = mkEl(); },
  };
  return doc;
}

const doc = fakeDoc();
attach(doc, {});
const first = doc.listeners.length;
assert.ok(first >= 3, 'attach binds mousemove / mouseleave / keydown');

attach(doc, {});
assert.strictEqual(doc.listeners.length, first, 'a second attach on the same body is a no-op');

doc.rewrite();                                   // <- VSCode writes the real webview content here
assert.strictEqual(doc.listeners.length, 0, 'the rewrite killed the listeners, as the browser would');

attach(doc, {});
assert.strictEqual(doc.listeners.length, first, 'attach re-arms after a rewrite — this is the bug that shipped');

attach(doc, {});
assert.strictEqual(doc.listeners.length, first, 'and does not stack duplicates on the new body either');

// ---- extractSentence: containing sentence around hovered index ----
assert.strictEqual(
  extractSentence('第一句。我在沉沦的时候暴饮暴食！第三句', 6),
  '我在沉沦的时候暴饮暴食！',
  'splits cleanly on Chinese sentence punctuation',
);
assert.strictEqual(
  extractSentence('我在沉沦的时候暴饮暴食', 2),
  '我在沉沦的时候暴饮暴食',
  'returns full single-sentence subtitle unchanged',
);

// ---- fullscreen mount, borderless tooltip, click-to-pin button & `e` hotkey ----
function richFakeDoc(textContent, attrs) {
  function mkEl(tag) {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      children: [],
      listeners: {},
      isConnected: true,
      parentNode: null,
      textContent: '',
      attributes: {},
      dataset: {},
      appendChild(c) {
        if (c.parentNode && c.parentNode.children) {
          c.parentNode.children = c.parentNode.children.filter(x => x !== c);
        }
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      removeChild(c) {
        this.children = this.children.filter(x => x !== c);
        c.parentNode = null;
      },
      get firstChild() { return this.children[0] || null; },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      dispatch(type, ev) { for (const fn of (this.listeners[type] || [])) fn(ev || { preventDefault() {}, stopPropagation() {} }); },
      getAttribute(k) { return this.attributes[k] || null; },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === '[data-bd-sentence]' && cur.attributes['data-bd-sentence']) return cur;
          if (sel === '#bd-pop' && cur.id === 'bd-pop') return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains && c.contains(target));
      },
      get offsetWidth() { return 160; },
      get offsetHeight() { return 80; },
    };
    return el;
  }
  const span = mkEl('div');
  span.attributes = Object.assign({}, attrs || {});
  const textNode = { nodeType: 3, nodeValue: textContent, parentElement: span, parentNode: span };
  const fsEl = mkEl('div');
  const body = mkEl('body');
  const docObj = {
    body,
    documentElement: body,
    fullscreenElement: fsEl,
    title: 'The Idle Beauty - YouTube',
    defaultView: { innerWidth: 1280, innerHeight: 720, location: { href: 'https://www.youtube.com/watch?v=3alTg3i7sw0' } },
    listeners: [],
    createElement: mkEl,
    createRange() {
      return { setStart() {}, setEnd() {}, getBoundingClientRect() { return { left: 10, right: 30 }; } };
    },
    caretRangeFromPoint() { return { startContainer: textNode, startOffset: 2 }; },
    addEventListener(type, fn, cap) { this.listeners.push({ type, fn, cap }); },
    removeEventListener(type, fn, cap) { this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.cap === cap)); },
    fire(type, ev) { for (const l of this.listeners) if (l.type === type) l.fn(ev); },
  };
  return { doc: docObj, fsEl, textNode, span };
}

(async () => {
  const savedCalls = [];
  const { doc: rdoc, fsEl, span } = richFakeDoc('我在沉沦的时候暴饮暴食', {
    'data-bd-sentence': '我在沉沦的时候暴饮暴食',
    'data-bd-translation': 'I binged on food while sinking into despair.',
    'data-bd-lang': 'mandarin',
  });
  let curMode = 'py';
  attach(rdoc, {
    getMode: () => curMode,
    setMode: m => { curMode = m; },
    lookup: async () => ({
      word: '沉沦',
      entries: [{ py: 'chen2 lun2', jy: 'cam4 leon4', d: ['to sink into'] }],
      chars: {},
    }),
    saveWord: async payload => {
      savedCalls.push(payload);
      return { ok: true, created: true };
    },
  });

  // Hover word -> mounts popup in fullscreenElement with borderless style and save button
  rdoc.fire('mousemove', { clientX: 20, clientY: 20, target: span });
  await new Promise(r => setTimeout(r, 10));
  const pop = fsEl.children.find(c => c.id === 'bd-pop');
  assert.ok(pop, 'popup mounts inside fullscreenElement when fullscreen is active');
  assert.ok(!String(pop.style.cssText || '').includes('border:1px'), 'popup has no border');
  const findBtn = el => el.tagName === 'BUTTON' ? el : (el.children || []).map(findBtn).find(Boolean);
  assert.strictEqual(findBtn(pop).textContent, '+ Convo · Mando', 'button shows active target language');

  // Press `a` -> does NOT save (reserved for YouTube prev subtitle)
  rdoc.fire('keydown', { key: 'a', target: span, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(savedCalls.length, 0, 'pressing a does not trigger save');

  // Press `e` hotkey while hovering -> saves word + original subtitle sentence + translation + URL
  rdoc.fire('keydown', { key: 'e', target: span, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(savedCalls.length, 1, 'pressing e saves hovered word');
  assert.strictEqual(savedCalls[0].word, '沉沦');
  assert.strictEqual(savedCalls[0].language, 'mandarin');
  assert.strictEqual(savedCalls[0].sentence, '我在沉沦的时候暴饮暴食');
  assert.strictEqual(savedCalls[0].translation, 'I binged on food while sinking into despair.');
  assert.strictEqual(savedCalls[0].sourceUrl, 'https://www.youtube.com/watch?v=3alTg3i7sw0');

  // Press `r` -> switches reading & button label & save target to Cantonese
  rdoc.fire('keydown', { key: 'r', target: span, preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(findBtn(pop).textContent, '+ Convo · Canto', 'pressing r switches button to Canto');

  // Click hovered word -> pins tooltip open with pointerEvents=auto; clicking button saves again
  rdoc.fire('click', { clientX: 20, clientY: 20, target: span, preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(pop.style.pointerEvents, 'auto', 'clicking word pins tooltip so button is clickable');
  const btn = findBtn(pop);
  assert.ok(btn, 'tooltip contains a save button');
  btn.dispatch('click');
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(savedCalls.length, 2, 'clicking tooltip button calls saveWord');
  assert.strictEqual(savedCalls[1].language, 'cantonese', 'save follows toggled reading language');
  assert.ok(btn.textContent.includes('Saved'), 'button updates to Saved confirmation');

  // Near-match confirmation flow: first save gets needsConfirm -> renders borderless near-match box ->
  // clicking Use sends targetDocId, pressing e again sends force: true.
  const nearCalls = [];
  const { doc: ndoc, fsEl: nfs, span: nspan } = richFakeDoc('压力大的时候容易暴饮', {});
  attach(ndoc, {
    getMode: () => 'py',
    lookup: async () => ({ word: '暴饮', entries: [{ py: 'bao4 yin3', jy: 'bou6 jam2', d: ['binge drink'] }], chars: {} }),
    saveWord: async payload => {
      nearCalls.push(payload);
      if (!payload.force && !payload.targetDocId) {
        return { ok: true, needsConfirm: true, created: false, matches: [{ id: 'doc_binge', simplified: '暴饮暴食', reason: 'longer form' }] };
      }
      return { ok: true, created: !payload.targetDocId, simplified: payload.targetDocId ? '暴饮暴食' : '暴饮' };
    },
  });
  ndoc.fire('mousemove', { clientX: 20, clientY: 20, target: nspan });
  await new Promise(r => setTimeout(r, 10));
  const npop = nfs.children.find(c => c.id === 'bd-pop');
  ndoc.fire('keydown', { key: 'e', target: nspan, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  const nearBox = npop.children.find(c => c.id === 'bd-near-box');
  assert.ok(nearBox, 'renders borderless near-match strip when backend returns needsConfirm');
  assert.strictEqual(findBtn(npop).textContent, 'Add anyway', 'main button switches to Add anyway');

  // Clicking Use button inside nearBox sends targetDocId
  const useBtn = findBtn(nearBox);
  assert.strictEqual(useBtn.textContent, 'Use');
  useBtn.dispatch('click');
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(nearCalls[1].targetDocId, 'doc_binge', 'clicking Use updates chosen existing doc');
  assert.ok(findBtn(npop).textContent.includes('Updated 暴饮暴食'), 'confirms existing entry updated');

  // Re-trigger near-match then press e a second time -> sends force: true
  ndoc.fire('keydown', { key: 'e', target: nspan, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  ndoc.fire('keydown', { key: 'e', target: nspan, preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(nearCalls[3].force, true, 'pressing e again confirms Add anyway with force=true');

  console.log('PASS — isCJK / toneColor / fwdMatch / accent / syllables / readingFor / lookupIn / attach re-arm / extractSentence / fullscreen save / near-match confirm all OK');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
