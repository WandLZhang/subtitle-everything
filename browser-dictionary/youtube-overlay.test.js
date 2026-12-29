// Node logic tests for youtube-overlay.js pure helpers. Run: node youtube-overlay.test.js
const assert = require('assert');
const { detectTrackLanguage, parseJson3, findCueAt, pickChineseTrack, stepCue } = require('./youtube-overlay.js');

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

// ---- stepCue: a (prev), s (repeat), d (next) ----
const navCues = [
  { start: 1000, end: 2999, text: '第一句' },
  { start: 3000, end: 5000, text: '第二句' },
  { start: 8000, end: 10000, text: '第三句' },
];
assert.strictEqual(stepCue([], 1000, 1), null, 'empty cues -> null');
assert.strictEqual(stepCue(navCues, 500, 1).start, 1000, 'before first cue: next jumps to first cue');
assert.strictEqual(stepCue(navCues, 500, 0).start, 1000, 'before first cue: repeat jumps to first cue');
assert.strictEqual(stepCue(navCues, 500, -1), null, 'before first cue: prev is null');
assert.strictEqual(stepCue(navCues, 998, 1).start, 3000, 'float rounding near cue 0 start still steps to cue 1');
assert.strictEqual(stepCue(navCues, 4200, -1).start, 1000, 'inside cue 1: prev jumps to cue 0');
assert.strictEqual(stepCue(navCues, 4200, 0).start, 3000, 'inside cue 1: repeat restarts cue 1');
assert.strictEqual(stepCue(navCues, 4200, 1).start, 8000, 'inside cue 1: next jumps to cue 2');
assert.strictEqual(stepCue(navCues, 6500, 1).start, 8000, 'silent gap: next skips straight to cue 2');
assert.strictEqual(stepCue(navCues, 6500, 0).start, 3000, 'silent gap: repeat replays cue 1');
assert.strictEqual(stepCue(navCues, 6500, -1).start, 3000, 'silent gap past end+400ms: prev returns to cue 1 first');
assert.strictEqual(stepCue(navCues, 8500, 1), null, 'at last cue: next returns null (never jumps backward)');
assert.strictEqual(stepCue(navCues, 8500, -1).start, 3000, 'at last cue: prev steps to cue 1');

// Live-mirror fallback seenLines (active line has end = Infinity)
const seen = [
  { start: 2000, end: 4999, text: '先講' },
  { start: 5000, end: Infinity, text: '而家講' },
];
assert.strictEqual(stepCue(seen, 6500, -1).start, 2000, 'fallback active line: prev jumps to earlier seen line');
assert.strictEqual(stepCue(seen, 6500, 0).start, 5000, 'fallback active line: repeat jumps to active line start');
assert.strictEqual(stepCue(seen, 6500, 1), null, 'fallback active line: next returns null');
assert.strictEqual(stepCue(seen, 2000, 1).start, 5000, 'after stepping back in fallback: next steps forward again');

console.log('PASS — detectTrackLanguage / pickChineseTrack / parseJson3 / findCueAt / stepCue all OK');
