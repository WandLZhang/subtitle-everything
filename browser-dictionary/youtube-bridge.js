// browser-dictionary — YouTube MAIN-world bridge (runs at document_start).
// Intercepts YouTube's signed timedtext URLs (which carry the session `pot` token) and accesses
// `#movie_player` caption track APIs that are invisible from Chrome MV3's ISOLATED world.
// Never holds secrets; communicates with youtube-overlay.js via window.postMessage.
(function () {
  'use strict';
  if (window.__bdYtBridgeInstalled) return;
  window.__bdYtBridgeInstalled = true;

  const tracksByVid = {}; // { [videoId]: { [lang]: url } }

  function noteUrl(raw) {
    try {
      const u = new URL(raw, location.href);
      if (!u.pathname.includes('timedtext')) return;
      const vid = u.searchParams.get('v') || '';
      const lang = u.searchParams.get('lang') || '';
      if (!vid) return;
      if (!tracksByVid[vid]) tracksByVid[vid] = {};
      tracksByVid[vid][lang || '_default'] = u.toString();
      window.postMessage({ source: 'bd-yt-bridge', type: 'timedtext', videoId: vid, lang, url: u.toString() }, '*');
    } catch (e) {}
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      try {
        const u = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url);
        if (typeof u === 'string' && u.includes('timedtext')) noteUrl(u);
      } catch (e) {}
      return origFetch.apply(this, args);
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      if (typeof url === 'string' && url.includes('timedtext')) noteUrl(url);
    } catch (e) {}
    return origOpen.call(this, method, url, ...rest);
  };

  function scanResources() {
    try {
      for (const e of performance.getEntriesByType('resource')) {
        if (e && typeof e.name === 'string' && e.name.includes('timedtext')) noteUrl(e.name);
      }
    } catch (e) {}
  }

  function getPlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  function opt(player, k, v) {
    try {
      return v === undefined ? player.getOption('captions', k) : player.setOption('captions', k, v);
    } catch (e) {
      return null;
    }
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  function findSeen(vid, langCode) {
    const map = tracksByVid[vid] || {};
    if (langCode) {
      const lc = langCode.toLowerCase();
      for (const [k, u] of Object.entries(map)) {
        if (k.toLowerCase() === lc || k.toLowerCase().startsWith(lc)) return { lang: k, url: u };
      }
    }
    const entries = Object.entries(map);
    return entries.length ? { lang: entries[0][0], url: entries[0][1] } : null;
  }

  async function borrowTrack(vid, targetLang) {
    scanResources();
    const existing = findSeen(vid, targetLang);
    if (existing) return existing;

    const player = getPlayer();
    const ccBtn = document.querySelector('.ytp-subtitles-button');
    const ccOn = () => ccBtn && ccBtn.getAttribute('aria-pressed') === 'true';

    if (player) {
      let list = opt(player, 'tracklist') || [];
      if (!list.length && ccBtn && !ccOn()) {
        ccBtn.click();
        await sleep(700);
        list = opt(player, 'tracklist') || [];
      }
      const lc = String(targetLang || '').toLowerCase();
      const want = list.find(t => (t.languageCode || '').toLowerCase() === lc)
        || list.find(t => (t.languageCode || '').toLowerCase().startsWith(lc));
      if (want) {
        opt(player, 'track', {});
        await sleep(300);
        opt(player, 'track', want);
        for (let i = 0; i < 30; i++) {
          scanResources();
          const hit = findSeen(vid, want.languageCode);
          if (hit) break;
          await sleep(150);
        }
        opt(player, 'track', {});
        if (ccOn()) ccBtn.click();
        return findSeen(vid, want.languageCode);
      }
    }

    if (ccBtn && !ccOn()) {
      ccBtn.click();
      for (let i = 0; i < 30; i++) {
        scanResources();
        if (findSeen(vid, '')) break;
        await sleep(200);
      }
      if (ccOn()) ccBtn.click();
    }
    return findSeen(vid, targetLang) || findSeen(vid, '');
  }

  window.addEventListener('message', async ev => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'bd-yt-overlay') return;
    const msg = ev.data;
    const player = getPlayer();

    if (msg.type === 'probe') {
      scanResources();
      let captionTracks = [];
      try {
        captionTracks = (player && player.getPlayerResponse && player.getPlayerResponse()?.captions?.playerCaptionsTracklistRenderer?.captionTracks) || [];
      } catch (e) {}
      const optionTracks = player ? (opt(player, 'tracklist') || []) : [];
      window.postMessage({
        source: 'bd-yt-bridge',
        type: 'probe-result',
        requestId: msg.requestId,
        videoId: msg.videoId,
        captionTracks: captionTracks.map(t => ({ languageCode: t.languageCode || '', kind: t.kind || '' })),
        optionTracks: optionTracks.map(t => ({ languageCode: t.languageCode || '', kind: t.kind || '' })),
        seenUrls: tracksByVid[msg.videoId] || {},
      }, '*');
      return;
    }

    if (msg.type === 'borrow') {
      const hit = await borrowTrack(msg.videoId, msg.langCode);
      window.postMessage({
        source: 'bd-yt-bridge',
        type: 'borrow-result',
        requestId: msg.requestId,
        videoId: msg.videoId,
        hit,
      }, '*');
    }
  });
})();
