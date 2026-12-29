// browser-dictionary — MV3 service worker.
// Handles all network requests (dictionary, Gemini subtitle translation, and Convo Live vocab
// saving) so host-page CSP (YouTube, VSCode webviews) never blocks them and credentials never enter
// page worlds.
importScripts('dict-core.js');

const ON_KEY = 'browser-dict-enabled';
const GEMINI_KEY = 'bd-gemini-key';
const CONVO_URL_KEY = 'bd-convo-url';
const CONVO_TOKEN_KEY = 'bd-convo-token';
const MODEL = 'gemini-3.5-flash-lite';

let dictPromise = null;
function dict() {
  if (!dictPromise) {
    dictPromise = fetch(BrowserDict.DICT_URL)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(j => j.entries)
      .catch(err => { dictPromise = null; throw err; });
  }
  return dictPromise;
}

const BATCH_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { i: { type: 'INTEGER' }, en: { type: 'STRING' } },
    required: ['i', 'en'],
  },
};

async function translateBatch(texts, promptLang, isAsr) {
  const cfg = await chrome.storage.local.get([GEMINI_KEY]);
  const key = String(cfg[GEMINI_KEY] || '').trim();
  if (!key) return { ok: false, error: 'No Gemini key configured' };

  const pr = `Translate each ${promptLang || 'Chinese'} subtitle to natural English`
    + (isAsr ? ' (auto-transcribed; may have ASR errors — infer meaning)' : '')
    + '. Return ONLY a JSON array of {"i":int,"en":string} for every input.\n\n'
    + JSON.stringify(texts.map((t, i) => ({ i, zh: t })));
  const reqBody = {
    contents: [{ parts: [{ text: pr }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: BATCH_SCHEMA,
      temperature: 0.2,
      maxOutputTokens: 32768,
    },
  };
  console.debug('[bd] translate-batch request:', { count: texts.length, promptLang, isAsr, model: MODEL });

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(key)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) },
      );
      const body = await r.text();
      console.debug('[bd] translate-batch response:', { status: r.status, attempt, bodyLen: body.length });
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 200)}`);
      const parts = JSON.parse(body).candidates[0].content.parts;
      const arr = JSON.parse(parts.filter(p => !p.thought).map(p => p.text || '').join(''));
      const out = texts.map(() => '');
      for (const x of arr) if (x && x.i >= 0 && x.i < out.length) out[x.i] = x.en || '';
      return { ok: true, translations: out };
    } catch (e) {
      console.warn(`[bd] ${MODEL} batch failed (attempt ${attempt}/2):`, e.message);
      if (attempt === 2) return { ok: false, error: `${MODEL}: ${e.message}` };
    }
  }
  return { ok: false, error: 'translation failed' };
}

async function translateOne(text, promptLang) {
  const cfg = await chrome.storage.local.get([GEMINI_KEY]);
  const key = String(cfg[GEMINI_KEY] || '').trim();
  if (!key) return { ok: false, error: 'No Gemini key configured' };

  const pr = `Translate this ${promptLang || 'Chinese'} subtitle line to natural English. Reply with the translation only, no quotes.\n\n${text}`;
  const reqBody = {
    contents: [{ parts: [{ text: pr }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
  };
  console.debug('[bd] translate-one request:', { text, promptLang, model: MODEL });
  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(key)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) },
    );
    const body = await r.text();
    console.debug('[bd] translate-one response:', { status: r.status, body });
    if (!r.ok) return { ok: false, error: `${MODEL} HTTP ${r.status}` };
    const out = JSON.parse(body).candidates[0].content.parts
      .filter(p => !p.thought)
      .map(p => p.text || '')
      .join('')
      .trim();
    return { ok: true, translation: out };
  } catch (e) {
    console.warn(`[bd] ${MODEL} live line failed:`, e.message);
    return { ok: false, error: `${MODEL}: ${e.message}` };
  }
}

async function addVocab(payload) {
  const cfg = await chrome.storage.local.get([CONVO_URL_KEY, CONVO_TOKEN_KEY]);
  const url = String(cfg[CONVO_URL_KEY] || '').trim();
  const token = String(cfg[CONVO_TOKEN_KEY] || '').trim();
  if (!url || !token) return { ok: false, error: 'Setup in popup' };

  const body = Object.assign({ action: 'add_vocab' }, payload);
  console.log('[bd] add-vocab request payload:', body);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
      },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    console.log('[bd] add-vocab response:', { status: r.status, body: text });
    if (!r.ok) {
      let msg = 'HTTP ' + r.status;
      try { msg = JSON.parse(text).error || msg; } catch (e) {}
      return { ok: false, error: msg };
    }
    const data = JSON.parse(text);
    return {
      ok: true,
      created: data.created,
      id: data.id,
      simplified: data.simplified,
      needsConfirm: !!data.needsConfirm,
      matches: Array.isArray(data.matches) ? data.matches : [],
      updatedExisting: !!data.updatedExisting,
    };
  } catch (e) {
    console.warn('[bd] add-vocab failed:', e);
    return { ok: false, error: 'Network error' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'bd-lookup') {
    dict()
      .then(d => sendResponse(BrowserDict.lookupIn(d, msg.text)))
      .catch(err => {
        console.warn('[browser-dictionary] dictionary unavailable:', err);
        sendResponse({ error: String(err) });
      });
    return true;
  }

  if (msg.type === 'bd-status') {
    dict()
      .then(d => sendResponse({ count: Object.keys(d).length }))
      .catch(err => sendResponse({ error: String(err) }));
    return true;
  }

  if (msg.type === 'bd-translate-batch') {
    translateBatch(msg.texts || [], msg.promptLang, !!msg.isAsr).then(sendResponse);
    return true;
  }

  if (msg.type === 'bd-translate-one') {
    translateOne(msg.text || '', msg.promptLang).then(sendResponse);
    return true;
  }

  if (msg.type === 'bd-add-vocab') {
    addVocab(msg.payload || {}).then(sendResponse);
    return true;
  }
});

async function paint(on) {
  await chrome.action.setBadgeText({ text: on ? '' : 'off' });
  await chrome.action.setBadgeBackgroundColor({ color: '#6b7076' });
  await chrome.action.setTitle({
    title: on
      ? 'browser-dictionary: on — hover a Chinese word (r switch · e save)'
      : 'browser-dictionary: off — click to enable',
  });
}

async function current() {
  const r = await chrome.storage.local.get(ON_KEY);
  return r[ON_KEY] !== false;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ON_KEY]) paint(changes[ON_KEY].newValue !== false);
});

chrome.runtime.onStartup.addListener(async () => paint(await current()));
chrome.runtime.onInstalled.addListener(async () => paint(await current()));
