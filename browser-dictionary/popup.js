// browser-dictionary — toolbar popup: controls, settings, and frame self-diagnosis.
const MODE_KEY = 'canto-dict-reading';
const ON_KEY = 'browser-dict-enabled';
const YT_ON_KEY = 'browser-dict-yt-enabled';
const GEMINI_KEY = 'bd-gemini-key';
const CONVO_URL_KEY = 'bd-convo-url';
const CONVO_TOKEN_KEY = 'bd-convo-token';

const $ = id => document.getElementById(id);
const set = (el, text, cls) => { el.textContent = text; el.className = cls || ''; };

// ---- controls & settings ----
chrome.storage.local.get(
  [MODE_KEY, ON_KEY, YT_ON_KEY, GEMINI_KEY, CONVO_URL_KEY, CONVO_TOKEN_KEY],
  r => {
    $('on').checked = r[ON_KEY] !== false;
    $('yt-on').checked = r[YT_ON_KEY] !== false;
    const mode = r[MODE_KEY] === 'py' ? 'py' : 'jy';
    $(mode).checked = true;
    $('gemini-key').value = r[GEMINI_KEY] || '';
    $('convo-url').value = r[CONVO_URL_KEY] || '';
    $('convo-token').value = r[CONVO_TOKEN_KEY] || '';
  },
);

$('on').addEventListener('change', e => chrome.storage.local.set({ [ON_KEY]: e.target.checked }));
$('yt-on').addEventListener('change', e => chrome.storage.local.set({ [YT_ON_KEY]: e.target.checked }));
for (const id of ['jy', 'py']) {
  $(id).addEventListener('change', e => { if (e.target.checked) chrome.storage.local.set({ [MODE_KEY]: id }); });
}

$('save-cfg').addEventListener('click', () => {
  chrome.storage.local.set(
    {
      [GEMINI_KEY]: $('gemini-key').value.trim(),
      [CONVO_URL_KEY]: $('convo-url').value.trim(),
      [CONVO_TOKEN_KEY]: $('convo-token').value.trim(),
    },
    () => {
      set($('cfg-status'), 'Saved', 'ok');
      setTimeout(() => set($('cfg-status'), '', 'hint'), 1800);
    },
  );
});

// ---- dictionary status ----
chrome.runtime.sendMessage({ type: 'bd-status' }, r => {
  if (chrome.runtime.lastError) return set($('dict'), 'service worker not responding', 'bad');
  if (!r) return set($('dict'), 'no reply from service worker', 'bad');
  if (r.error) return set($('dict'), 'failed — ' + r.error, 'bad');
  set($('dict'), `ready · ${r.count.toLocaleString()} words`, 'ok');
});

// ---- frame self-diagnosis ----
function probe() {
  return {
    url: location.href,
    attached: !!(document.body && document.body.__browserDict),
    hasEngine: typeof BrowserDict !== 'undefined',
  };
}

chrome.tabs.query({ active: true, currentWindow: true }, async tabs => {
  const tab = tabs[0];
  if (!tab) return set($('tab'), 'no active tab', 'bad');

  let frames;
  try {
    frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
  } catch (e) {
    return set($('tab'), 'cannot enumerate frames — ' + e.message, 'bad');
  }
  if (!frames || !frames.length) return set($('tab'), 'no frames reported', 'bad');

  const rows = await Promise.all(frames.map(async f => {
    try {
      const r = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [f.frameId] }, func: probe,
      });
      return { url: f.url, probe: r && r[0] && r[0].result };
    } catch (e) {
      return { url: f.url, refused: e.message };
    }
  }));

  const live = rows.filter(r => r.probe && r.probe.attached).length;
  set($('tab'), `${live} of ${rows.length} frame(s) attached`, live === rows.length ? 'ok' : 'bad');

  const list = $('frames');
  for (const r of rows) {
    const li = document.createElement('li');
    const state = document.createElement('span');
    if (r.refused && /ExtensionsSettings policy/i.test(r.refused)) {
      set(state, 'blocked by Chrome admin policy — no extension can run here', 'bad');
    } else if (r.refused) set(state, 'injection refused: ' + r.refused, 'bad');
    else if (!r.probe) set(state, 'no result', 'bad');
    else if (r.probe.attached) set(state, 'attached', 'ok');
    else set(state, r.probe.hasEngine ? 'engine present, not attached' : 'no content script', 'bad');
    li.appendChild(state);
    li.appendChild(document.createTextNode(' — ' + String(r.url).slice(0, 110)));
    list.appendChild(li);
  }
});
