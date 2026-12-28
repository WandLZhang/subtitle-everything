// Node logic tests for youtube-overlay.js pure helpers. Run: node youtube-overlay.test.js
const assert = require('assert');
const { detectTrackLanguage, parseJson3, findCueAt, pickChineseTrack } = require('./youtube-overlay.js');

// ---- detectTrackLanguage ----
assert.deepStrictEqual(
  detectTrackLanguage('yue'),
  { language: 'cantonese', reading: 'jy', promptLang: 'Hong Kong colloquial Cantonese' },
  'yue -> cantonese / jyutping',
);
assert.deepStrictEqual(
  detectTrackLanguage('zh-HK'),
  { language: 'cantonese', reading: 'jy', promptLang: 'Hong Kong colloquial Cantonese' },
  'zh-HK -> cantonese / jyutping',
);
assert.deepStrictEqual(
  detectTrackLanguage('zh-Hans'),
  { language: 'mandarin', reading: 'py', promptLang: 'Mandarin Chinese' },
  'zh-Hans -> mandarin / pinyin',
);
assert.deepStrictEqual(
  detectTrackLanguage('zh'),
  { language: 'mandarin', reading: 'py', promptLang: 'Mandarin Chinese' },
  'zh -> mandarin / pinyin',
);

// ---- pickChineseTrack ----
assert.strictEqual(
  pickChineseTrack([
    { languageCode: 'en' },
    { languageCode: 'zh-Hans' },
    { languageCode: 'yue', kind: 'asr' },
  ]).languageCode,
  'yue',
  'prefers yue over zh-Hans when present',
);
assert.strictEqual(
  pickChineseTrack([
    { languageCode: 'en' },
    { languageCode: 'zh-HK' },
    { languageCode: 'zh-CN' },
  ]).languageCode,
  'zh-HK',
  'prefers zh-HK over zh-CN when yue absent',
);
assert.strictEqual(
  pickChineseTrack([
    { languageCode: 'en' },
    { languageCode: 'zh-Hans' },
  ]).languageCode,
  'zh-Hans',
  'picks zh-Hans for Mandarin video',
);
assert.strictEqual(pickChineseTrack([{ languageCode: 'en' }]), null, 'null when no Chinese track');

// ---- parseJson3: skips aAppend duplicates & trims ASR overlaps ----
const cues = parseJson3({
  events: [
    { tStartMs: 1000, dDurationMs: 5000, segs: [{ utf8: '我在沉沦的时候\n暴饮暴食' }] },
    { tStartMs: 1500, dDurationMs: 1000, aAppend: 1, segs: [{ utf8: 'duplicate' }] },
    { tStartMs: 3000, dDurationMs: 2500, segs: [{ utf8: '下一句' }] },
  ],
});
assert.strictEqual(cues.length, 2, 'drops aAppend rolling duplicate');
assert.strictEqual(cues[0].text, '我在沉沦的时候 暴饮暴食', 'joins newlines cleanly');
assert.strictEqual(cues[0].end, 2999, 'trims overlapping cue end to next.start - 1');
assert.strictEqual(cues[1].start, 3000);

// ---- findCueAt: binary search latest cue ----
assert.strictEqual(findCueAt(cues, 500), null, 'before first cue -> null');
assert.strictEqual(findCueAt(cues, 1500).text, '我在沉沦的时候 暴饮暴食', 'inside first cue');
assert.strictEqual(findCueAt(cues, 3100).text, '下一句', 'at second cue');
assert.strictEqual(findCueAt(cues, 6000), null, 'past end + 400ms -> null');

console.log('PASS — detectTrackLanguage / pickChineseTrack / parseJson3 / findCueAt all OK');
