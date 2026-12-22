// Speeds through audio and video ads in the Spotify web player.
//
// Runs in the page's own JavaScript world ("world": "MAIN" in manifest.json) at
// document_start, so the play() hook below is in place before Spotify's code runs.
//
// While the player shows an ad, the media element playing it is muted and played at
// 16x, so a 30 s ad is over in about 2 s, and the tab is muted (js/ad-mute.js +
// js/background.js). Nothing else is changed: Spotify still plays the ad to its end
// and moves on by itself, so its servers see nothing unusual.
//
// Songs are never touched. Spotify streams them (DRM protected) through MediaSource,
// so their element's source is a blob: URL. Ads are plain files (e.g. from
// adstudio-assets.scdn.co): only those, and only if no longer than an ad, are sped up.
//
// Separately, if Spotify refuses a song's DRM licence (HTTP 429: too many songs loaded
// too quickly), the player skips from song to song, each skip asking for another
// licence, and the limit never runs out. Playback is then paused with Spotify's own
// pause action, and a notice asks to wait before playing again.
(() => {
  'use strict';

  const log = (...args) => console.log('%c[Assume We Premium]', 'color:#1db954;font-weight:bold', ...args);

  const MAX_RATE = 16;
  const MAX_AD_SECONDS = 65;       // longer media is not an ad: never touched
  const MAX_AD_BREAK_MS = 90000;   // an ad shown for longer means detection is stuck
  const CHECK_EVERY_MS = 300;

  // Spotify plays media through <audio>/<video> elements that are often not in the
  // page, so we remember every one that gets played. Weakly: Spotify creates one per
  // song, and holding on to them would keep their buffered audio in memory.
  const tracked = new WeakSet();
  let mediaRefs = [];
  const savedState = new Map();     // element -> { muted, playbackRate } before we changed it
  const loadedSinceAd = new Set();  // elements that ended or loaded new media during the ad
  let adStartedAt = 0;
  let detectionStuck = false;

  const sourceOf = (el) => el.currentSrc || el.src || '';

  function track(el) {
    if (tracked.has(el)) return;
    tracked.add(el);
    mediaRefs.push(new WeakRef(el));
    // New media on the element: give it back its normal state at once; it is sped up
    // again only if it turns out to be another ad.
    const onNewMedia = () => {
      if (!adStartedAt) return;
      loadedSinceAd.add(el);
      restore(el);
    };
    el.addEventListener('ended', onNewMedia);
    el.addEventListener('emptied', onNewMedia);
    el.addEventListener('loadstart', onNewMedia);
    el.addEventListener('durationchange', () => { if (adStartedAt) handle(el); });
  }

  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    track(this);
    if (adStartedAt) handle(this);
    return nativePlay.apply(this, arguments);
  };

  function allMedia() {
    document.querySelectorAll('audio, video').forEach(track);
    const alive = [];
    mediaRefs = mediaRefs.filter((ref) => {
      const el = ref.deref();
      if (el) alive.push(el);
      return !!el;
    });
    return alive;
  }

  function isAdMedia(el) {
    const src = sourceOf(el);
    if (!src || src.startsWith('blob:')) return false;  // songs and episodes stream as blob:
    const d = el.duration;
    if (Number.isFinite(d)) return d <= MAX_AD_SECONDS;
    // Unknown length: only media that was already there when the ad showed up.
    return !loadedSinceAd.has(el);
  }

  function handle(el) {
    if (!isAdMedia(el)) {
      restore(el);
      return;
    }
    try {
      if (!savedState.has(el)) savedState.set(el, { muted: el.muted, playbackRate: el.playbackRate });
      el.muted = true;
      el.playbackRate = MAX_RATE;
    } catch (e) { /* some elements refuse some values; not critical */ }
  }

  function restore(el) {
    const state = savedState.get(el);
    if (!state) return;
    savedState.delete(el);
    try {
      el.playbackRate = state.playbackRate === MAX_RATE ? 1 : state.playbackRate;
      el.muted = state.muted;
    } catch (e) { /* keep going */ }
  }

  function endAd(message) {
    log(message);
    adStartedAt = 0;
    for (const el of [...savedState.keys()]) restore(el);
    loadedSinceAd.clear();
    window.dispatchEvent(new Event('assume-we-premium:ad-end'));
  }

  // How the player shows an ad. Returns a short description, or null.
  function adOnScreen() {
    const bar = document.querySelector('[data-testid="now-playing-bar"]');
    const adType = bar && bar.getAttribute('data-testadtype');
    if (adType && adType !== 'ad-type-none') return 'now-playing-bar ' + adType;
    const label = document.querySelector(
      '[data-testid="context-item-info-ad-subtitle"], [data-testid="context-item-info-ad-title"], [data-testid="ad-type-indicator"]');
    if (label) return label.getAttribute('data-testid');
    return null;
  }

  // The ad's media in detail; songs only counted.
  function describeMedia() {
    const media = allMedia();
    const songs = media.filter((el) => sourceOf(el).startsWith('blob:'));
    const others = media.filter((el) => !songs.includes(el)).map((el) => {
      const src = sourceOf(el);
      let from = 'none';
      if (src) { try { from = new URL(src).hostname; } catch (e) { from = '?'; } }
      return `${el.tagName.toLowerCase()}(src=${from} duration=${Math.round(el.duration)} time=${Math.round(el.currentTime)} paused=${el.paused})`;
    });
    return [...others, songs.length + ' song element(s)', songs.filter((el) => !el.paused).length + ' playing'].join(' ');
  }

  const secondsSince = (time) => Math.round((Date.now() - time) / 1000);

  function checkForAd() {
    const shown = adOnScreen();

    if (!shown) {
      detectionStuck = false;
      if (adStartedAt) endAd('ad gone after ' + secondsSince(adStartedAt) + ' s');
      return;
    }
    if (detectionStuck) return;

    if (!adStartedAt) {
      adStartedAt = Date.now();
      window.dispatchEvent(new Event('assume-we-premium:ad-start'));
      log('ad detected (' + shown + '), speeding it up | media: ' + describeMedia());
    } else if (Date.now() - adStartedAt > MAX_AD_BREAK_MS) {
      endAd('the page still shows an ad after ' + secondsSince(adStartedAt) +
        ' s: stopping until it goes away | media: ' + describeMedia());
      detectionStuck = true;
      return;
    }

    allMedia().forEach(handle);
  }

  setInterval(() => {
    try { checkForAd(); } catch (e) { /* try again next time */ }
  }, CHECK_EVERY_MS);

  // ------------------------------------------------- licence refused (HTTP 429)

  // Spotify's own media actions (what the keyboard's pause key does).
  const mediaActions = {};
  if (window.MediaSession && MediaSession.prototype.setActionHandler) {
    const nativeSetActionHandler = MediaSession.prototype.setActionHandler;
    MediaSession.prototype.setActionHandler = function (action, handler) {
      mediaActions[action] = handler;
      return nativeSetActionHandler.apply(this, arguments);
    };
  }

  // Pause, never toggle: safe to call again when already paused.
  function pausePlayback() {
    if (typeof mediaActions.pause === 'function') {
      try { mediaActions.pause({ action: 'pause' }); return; } catch (e) { /* fall back below */ }
    }
    for (const el of allMedia()) {
      if (!el.paused) { try { el.pause(); } catch (e) { /* keep going */ } }
    }
  }

  const NOTICE_TEXT = (navigator.language || '').toLowerCase().startsWith('it')
    ? 'Spotify sta rifiutando le canzoni perché ne sono state caricate troppe in poco tempo, ' +
      'quindi le saltava una dopo l\'altra. Ho messo in pausa: aspetta qualche minuto prima di premere play.'
    : 'Spotify is refusing songs because too many were loaded too quickly, so it was skipping ' +
      'through them. Playback is paused: wait a few minutes before pressing play.';
  let notice = null;
  let noticeTimer = 0;

  function hideNotice() {
    clearTimeout(noticeTimer);
    if (notice) notice.remove();
  }

  function showNotice() {
    if (!document.body) return;
    if (!notice) {
      notice = document.createElement('div');
      notice.setAttribute('role', 'alert');
      notice.title = 'Assume We Premium';
      Object.assign(notice.style, {
        position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
        zIndex: '2147483647', maxWidth: '460px', padding: '12px 16px', borderRadius: '8px',
        background: '#282828', color: '#fff', borderLeft: '4px solid #1db954',
        font: '14px/1.4 sans-serif', boxShadow: '0 4px 12px rgba(0,0,0,.5)', cursor: 'pointer',
      });
      notice.addEventListener('click', hideNotice);
    }
    notice.textContent = NOTICE_TEXT;
    document.body.appendChild(notice);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, 20000);
  }

  let lastRefusalLog = 0;
  function onLicenceRefused() {
    pausePlayback();
    showNotice();
    if (Date.now() - lastRefusalLog > 10000) {
      lastRefusalLog = Date.now();
      log('Spotify refused a song licence (429). Playback paused to stop the skipping.');
    }
  }

  // Only watches the licence answers: Spotify gets the very same response, untouched.
  const LICENCE_URL = /\/widevine-license\//;
  window.fetch = new Proxy(window.fetch, {
    apply(target, thisArg, args) {
      const result = Reflect.apply(target, thisArg, args);
      try {
        const url = args[0] instanceof Request ? args[0].url : String(args[0]);
        if (LICENCE_URL.test(url)) {
          result.then((response) => { if (response.status === 429) onLicenceRefused(); }, () => {});
        }
      } catch (e) { /* not a URL */ }
      return result;
    },
  });

  log('ad blocker active');
})();
