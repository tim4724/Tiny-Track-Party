
// =====================================================================
// Shared gallery helpers — card factory, button rows, URL builder, lazy loading,
// state persisted in localStorage so settings survive page nav.
//
// ONE RULE FOR THE CONTROLS: the toolbar sets every card, a card's own buttons
// change that card, and the last of the two to be pressed wins.
//
// The gallery is a no-relay preview surface: each card is an iframe that
// loads the real display (`/?scenario=…`) or controller
// (`/controller/index.html?scenario=…`) page so the page's TestHarness drives a
// single screen without ever touching the relay. UI regressions show up here.
// =====================================================================

import { LOCALES } from './shared/i18n.js';

export const DISPLAY_AR_DIMS = {
  '16x9': { w: 1920, h: 1080 },
  '21x9': { w: 2560, h: 1080 },
  '4x3':  { w: 1600, h: 1200 },
  '1x1':  { w: 1200, h: 1200 }
};

// Controller preview devices. Dimensions are CSS pixels in the device's
// native portrait orientation; controllerDims turns them.
export const CONTROLLER_DEVICES = [
  { id: 'iphone15pm', label: 'iPhone 15 Pro Max', w: 430, h: 932 },
  { id: 'iphone14',   label: 'iPhone 14',         w: 390, h: 844 },
  { id: 'iphonese',   label: 'iPhone SE (3rd)',   w: 375, h: 667 },
  { id: 'pixel8',     label: 'Pixel 8',           w: 412, h: 915 },
  { id: 'galaxys23',  label: 'Galaxy S23',        w: 360, h: 780 },
  { id: 'zfoldcover', label: 'Galaxy Z Fold cover', w: 280, h: 653 }
];
function findDevice(id) {
  for (var i = 0; i < CONTROLLER_DEVICES.length; i++) {
    if (CONTROLLER_DEVICES[i].id === id) return CONTROLLER_DEVICES[i];
  }
  return CONTROLLER_DEVICES[1]; // iPhone 14 fallback
}
export function controllerDims(state) {
  var dev = findDevice(state.controllerDevice);
  return state.controllerOrientation === 'landscape' ? { w: dev.h, h: dev.w } : { w: dev.w, h: dev.h };
}

const STATE_KEY = 'tinytrack_gallery_state_v1';
const defaults = {
  displayAR: '16x9',
  controllerDevice: 'iphone14',
  controllerOrientation: 'landscape',   // the controller is landscape-only now
  viewAs: 0,
  detail: 'full',
  lang: 'en',
  trackView: 'overview',
  // What each card's own buttons chose, by screen (or track) id.
  displayPicks: {},
  phonePicks: {},
  trackPicks: {}
};
export function loadState() {
  try {
    var raw = localStorage.getItem(STATE_KEY);
    if (!raw) return Object.assign({}, defaults);
    return Object.assign({}, defaults, JSON.parse(raw));
  } catch (e) { return Object.assign({}, defaults); }
}
export function saveState(state) {
  try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) {}
}

// --- URL helpers ---
function qs(obj) {
  var parts = [];
  for (var k in obj) {
    if (obj[k] === undefined || obj[k] === null || obj[k] === '') continue;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]));
  }
  return parts.length ? '?' + parts.join('&') : '';
}

// Display page is served at `/`. Any scenario keeps the page off the relay.
// dpr=0.5 caps the preview's render resolution (Stage reads it): the iframe
// lays out at full logical size (1920×1080) and is only shrunk by a parent CSS
// transform, so without the cap every ~500px thumbnail renders and retains 4K-class
// framebuffers on a 2× screen. Still ~2× oversampled at typical card scale (~0.26).
// The card's "Open ↗" link strips it (openHref), so a real tab renders full-res.
export function displayURL(scenario, params) {
  return '/' + qs(Object.assign({ scenario: scenario, dpr: 0.5, lang: loadState().lang }, params));
}

// The same page as a standalone tab: drop the preview-only low-res cap.
function openHref(url) {
  return url.replace(/([?&])dpr=[^&]*&?/, '$1').replace(/[?&]$/, '');
}

// Controller page is served at its canonical path. (It's also reachable in
// play via a `/<room-code>` segment, but we don't use that here: the join
// code `GALLERY` collides with the reserved `gallery` route, and any other
// code is just an indirection — `/controller/index.html` serves the same
// page and the TestHarness drives it from `?scenario=…`.)
export function controllerURL(scenario, colorIdx) {
  return '/controller/index.html' + qs({ scenario: scenario, color: colorIdx, lang: loadState().lang });
}

// --- Lazy loading queue ---
// Limits concurrent iframe loads so we don't blow past browser connection
// limits (ERR_INSUFFICIENT_RESOURCES). Queue drains when iframes emit
// 'load' events or after a timeout fallback.
const MAX_CONCURRENT = 4;
let active = 0;
let queue = [];
// Paused while a header <select> popup is (or may be) open. Chrome closes
// open <select> popups whenever an iframe load completes in the same
// document, so we hold off starting new loads while the popup is visible.
let paused = false;
let pauseSafetyTimer = null;
const PAUSE_SAFETY_MS = 3000;
function setLoadingPaused(p) {
  if (paused === p) return;
  paused = p;
  clearTimeout(pauseSafetyTimer);
  pauseSafetyTimer = null;
  if (paused) {
    pauseSafetyTimer = setTimeout(function() { setLoadingPaused(false); }, PAUSE_SAFETY_MS);
  } else {
    _drain();
  }
}
// Started tasks awaiting load/error/timeout. Tracked so resetQueue() can
// abandon them: on re-render the old iframes are torn out of the DOM and
// never fire `load`, so their slots would otherwise stay held for 12s.
let inflight = [];
function _drain() {
  while (!paused && active < MAX_CONCURRENT && queue.length) {
    // `let` so each iteration closes over its own task/done/iframe.
    let task = queue.shift();
    let iframe = task.iframe;
    let done = false;
    let fallback = null;
    task.started = true;
    active++;
    let cleanup = function() {
      clearTimeout(fallback);
      iframe.removeEventListener('load', finish);
      iframe.removeEventListener('error', finish);
      let idx = inflight.indexOf(task); if (idx >= 0) inflight.splice(idx, 1);
      active--;
    };
    let finish = function() {
      if (done) return; done = true;
      cleanup();
      task.onDone && task.onDone();
      _drain();
    };
    // Abandon a started load without firing onDone — used when the card is
    // torn down mid-load (resetQueue), so the slot is released immediately.
    task.cancel = function() { if (done) return; done = true; cleanup(); };
    inflight.push(task);
    iframe.addEventListener('load', finish);
    iframe.addEventListener('error', finish);
    // Fallback: the display page loads a WebGL scene + GLBs, so give it a
    // generous window before assuming the load event was missed. Cleared in
    // cleanup() so it doesn't sit pending for 12s after a normal load.
    fallback = setTimeout(finish, 12000);
    // task.url is mutable: _setUrl can retarget a not-yet-started task. A loaded
    // frame is REPLACED, or every variation tried would be a step for Back.
    if (iframe.src) iframe.contentWindow.location.replace(task.url);
    else iframe.src = task.url;
  }
}
function enqueueLoad(iframe, url, onDone) {
  var task = { iframe: iframe, url: url, onDone: onDone, started: false, cancel: null };
  queue.push(task);
  _drain();
  return task;
}
// Abandon all queued + in-flight loads. Called at the top of render() before
// the strip is rebuilt: the old iframes are about to leave the DOM (so their
// load events would never fire), and their concurrency slots must be released
// immediately or the new cards stall until the 12s fallback.
function resetQueue() {
  queue = [];
  var pending = inflight.slice();
  inflight = [];
  for (var i = 0; i < pending.length; i++) if (pending[i].cancel) pending[i].cancel();
}

// Auto-pause loading while a <select> popup is open. Only selects need this —
// buttons have no popup that an iframe load can clobber.
function pauseWhileOpen(sel) {
  sel.addEventListener('pointerdown', function() { setLoadingPaused(true); });
  sel.addEventListener('focus', function() { setLoadingPaused(true); });
  sel.addEventListener('change', function() { setLoadingPaused(false); });
  sel.addEventListener('blur', function() { setLoadingPaused(false); });
}

// --- Controls ---
function field(label, control) {
  var box = document.createElement('div');
  box.className = 'group';
  var name = document.createElement('span');
  name.className = 'group__label';
  name.textContent = label;
  box.append(name, control);
  return box;
}

// A labelled row of buttons that picks one value. options: [[value, text]];
// `swatches` paints each button that colour instead of writing its text.
// `paint(value, allowed)` lights a value (or a list of them) and greys the ones outside `allowed`.
export function pickRow(label, options, onPick, swatches) {
  var seg = document.createElement('div');
  seg.className = 'seg';
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', label);
  var buttons = options.map(function(option, i) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctrl';
    if (swatches) {
      b.classList.add('swatch');
      b.style.setProperty('--swatch', swatches[i]);
      b.title = option[1];
      b.setAttribute('aria-label', option[1]);
    } else b.textContent = option[1];
    b.addEventListener('click', function() { onPick(option[0]); });
    seg.append(b);
    return b;
  });
  var row = field(label, seg);
  row.paint = function(value, allowed) {
    buttons.forEach(function(b, i) {
      b.setAttribute('aria-pressed', String([].concat(value).includes(options[i][0])));
      b.disabled = !!allowed && !allowed.includes(options[i][0]);
    });
  };
  return row;
}

// The toolbar's versions: bound to a key of the saved state.
export function bindRow(state, key, label, options, onChange, swatches) {
  var row = pickRow(label, options, function(value) {
    state[key] = value; saveState(state); row.paint(value); onChange();
  }, swatches);
  row.paint(state[key]);
  return row;
}
export function bindSelect(state, key, label, options, onChange) {
  var sel = document.createElement('select');
  sel.setAttribute('aria-label', label);
  options.forEach(function(o) { sel.append(new Option(o[1], o[0])); });
  sel.value = state[key];
  sel.addEventListener('change', function() { state[key] = sel.value; saveState(state); onChange(); });
  pauseWhileOpen(sel);
  return field(label, sel);
}
// The language every card is shown in, each under its own name.
export function bindLanguage(state, onChange) {
  return bindSelect(state, 'lang', 'Language', Object.keys(LOCALES).map(function(lang) {
    return [lang, new Intl.DisplayNames(lang, { type: 'language' }).of(lang)];
  }), onChange);
}
export function bindToggle(state, key, label, onChange) {
  var b = document.createElement('button');
  b.type = 'button';
  b.className = 'ctrl';
  b.textContent = label;
  b.setAttribute('aria-pressed', String(!!state[key]));
  b.addEventListener('click', function() {
    state[key] = !state[key];
    b.setAttribute('aria-pressed', String(state[key]));
    saveState(state); onChange();
  });
  return b;
}

// Which sections show, for a gallery too long to scroll.
export function sectionRow(state, key, names, onChange) {
  if (!names.includes(state[key])) state[key] = '';
  return bindRow(state, key, 'Show', [['', 'All']].concat(names.map(function(n) { return [n, n]; })), onChange);
}

// --- Card factory ---
export function makeCard(opts) {
  // opts: { title, frameClass, logical, url, animated, rows, link }
  // `link` stands where "Open ↗" would, for a card with a page of its own.
  // `rows` are the card's own controls (pickRow), under its picture.
  var card = document.createElement('div');
  card.className = 'card';

  var head = document.createElement('div');
  head.className = 'card-title';
  var title = document.createElement('span');
  title.textContent = opts.title;
  head.appendChild(title);

  var link = document.createElement('a');
  link.className = 'open-link'; link.target = '_blank'; link.rel = 'noopener';
  link.textContent = 'Open ↗'; link.href = openHref(opts.url);
  head.appendChild(opts.link || link);
  card.appendChild(head);

  var wrap = document.createElement('div');
  wrap.className = 'frame-wrap ' + opts.frameClass + ' pending';
  var iframe = document.createElement('iframe');
  iframe.setAttribute('title', opts.title);
  wrap.appendChild(iframe);

  // Animated previews idle on a single painted frame to save GPU (see the display
  // TestHarness). The preview iframe is pointer-events:none (page-scroll pass-through),
  // so it can't take a click — this overlay lives in the parent doc and turns the whole
  // preview into a play/pause surface. Paused: a dimming scrim + ▶. Playing: it clears;
  // hovering reveals the ❚❚ to pause again. Drives the iframe's window.__preview hook.
  var playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'frame-play';
  playBtn.hidden = !opts.animated;
  var playIcon = document.createElement('span');
  playIcon.className = 'frame-play__icon';
  playBtn.appendChild(playIcon);
  wrap.appendChild(playBtn);
  var showPaused = function(paused) {
    playBtn.classList.toggle('is-paused', paused);
    playIcon.textContent = paused ? '▶' : '❚❚';
    playBtn.setAttribute('aria-label', paused ? 'Play preview' : 'Pause preview');
  };
  showPaused(true); // matches the scene's initial auto-idle (holdFrame)
  playBtn.addEventListener('click', function() {
    var p; try { p = iframe.contentWindow && iframe.contentWindow.__preview; } catch (_) { p = null; }
    if (!p) return;            // scene not booted yet — ignore (it's still idle)
    // Asked of the scene, never a flag kept here.
    var running = p.running();
    if (running) p.pause(); else p.play();
    showPaused(running);
  });
  card.appendChild(wrap);
  if (opts.rows && opts.rows.length) {
    var controls = document.createElement('div');
    controls.className = 'card-controls';
    controls.append(...opts.rows);
    card.appendChild(controls);
  }

  // Mutable dim state — applyDims lets callers re-layout an existing card
  // (device swap, orientation flip) without rebuilding the iframe, preserving
  // its loaded content.
  var curW;
  function applyDims(logical) {
    curW = logical.w;
    wrap.style.aspectRatio = logical.w + ' / ' + logical.h;
    iframe.style.width = logical.w + 'px';
    iframe.style.height = logical.h + 'px';
    rescale();
  }
  function rescale() {
    var rect = wrap.getBoundingClientRect();
    if (!rect.width) return;
    iframe.style.transform = 'scale(' + (rect.width / curW) + ')';
  }
  applyDims(opts.logical);
  var _raf = requestAnimationFrame(rescale);
  var ro = new ResizeObserver(rescale);
  ro.observe(wrap);

  // Generation counter — each loadUrl bumps it, and onDone early-exits if
  // it no longer matches. Needed because rapid _setUrl calls on an already-
  // loaded card queue multiple concurrent loadUrl calls whose `load` event
  // listeners all fire against the same iframe once the final src settles.
  var _loadGen = 0;
  function loadUrl(url) {
    var gen = ++_loadGen;
    link.href = openHref(url);
    var task = enqueueLoad(iframe, url, function() {
      if (card._task === task) card._task = null;
      if (gen !== _loadGen) return;
      wrap.classList.remove('pending');
      showPaused(true);
      card._loaded = true;
      var pending = card._pendingUrl;
      card._pendingUrl = null;
      if (pending && pending !== task.url) {
        wrap.classList.add('pending');
        loadUrl(pending);
      }
    });
    card._task = task;
  }

  card._loadUrl = loadUrl;
  card._initialUrl = opts.url;
  card._applyDims = applyDims;
  // Called by the page's render() before it tears down the strip, so stale
  // observers / pending callbacks don't pile up across re-renders.
  card._destroy = function() { ro.disconnect(); cancelAnimationFrame(_raf); };
  // Retarget the card to a new URL. For already-mounted cards this swaps
  // the iframe src in place (no DOM rebuild); for cards still awaiting
  // lazy-mount it updates _initialUrl so lazyMount picks the new target.
  card._setUrl = function(url, animated) {
    if (url === card._initialUrl) return;
    playBtn.hidden = !animated;
    card._initialUrl = url;
    link.href = openHref(url);
    if (card._task) {
      // A load for this card is queued or in flight. If it hasn't started,
      // retarget it in place (no stale-URL load, no extra slot consumed);
      // if it's already loading, chain the new URL after it via _pendingUrl.
      if (!card._task.started) card._task.url = url;
      else card._pendingUrl = url;
    } else if (card._loaded) {
      wrap.classList.add('pending');
      loadUrl(url);
    }
    // else: not yet lazy-mounted — _initialUrl (set above) is what lazyMount
    // will load, so there's nothing more to queue.
  };
  return card;
}

// --- Intersection-based lazy mount ---
// Observes cards and calls loadUrl only when they approach viewport, so the
// browser isn't slammed with every WebGL display iframe at once.
// Returns the IntersectionObserver so the caller can disconnect it on the
// next render() (it holds references to every card it observes).
function lazyMount(cards) {
  if (!('IntersectionObserver' in window)) {
    for (var i = 0; i < cards.length; i++) cards[i]._loadUrl(cards[i]._initialUrl);
    return null;
  }
  var io = new IntersectionObserver(function(entries) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].isIntersecting) {
        var c = entries[i].target;
        io.unobserve(c);
        c._loadUrl(c._initialUrl);
      }
    }
  }, { rootMargin: '400px 0px' });
  for (var j = 0; j < cards.length; j++) io.observe(cards[j]);
  return io;
}

// --- The grid ---
// Sections of cards under `host`, all at one size: makeCard's, whose frames it
// loads and lets go of, or a page's own elements. `show` builds it afresh;
// `filter` hides sections without touching a loaded frame.
export function cardGrid(host) {
  var cards = [];
  var io = null;
  return {
    show: function(sections) {
      resetQueue();
      if (io) io.disconnect();
      cards.forEach(function(c) { if (c._destroy) c._destroy(); });
      host.replaceChildren();
      cards = [];
      sections.forEach(function(section) {
        var box = document.createElement('section');
        box.dataset.section = section.title;
        var h = document.createElement('h2');
        h.className = 'rail-title';
        h.textContent = section.title;
        var strip = document.createElement('div');
        strip.className = 'scenario-strip';
        strip.append(...section.cards);
        box.append(h, strip);
        host.append(box);
        cards.push(...section.cards);
      });
      io = lazyMount(cards.filter(function(c) { return c._loadUrl; }));
    },
    filter: function(name) {
      for (var box of host.children) box.hidden = !!name && box.dataset.section !== name;
    },
    relayout: function(logical) {
      cards.forEach(function(c) { c._applyDims(logical); });
    },
    size: function(px) { host.style.setProperty('--card-min', px + 'px'); }
  };
}

// --- Screens with variations (the display and phone galleries) ---
// The cards for `screens` (shared/galleryScenarios.js screenCards), as cardGrid
// sections. With `every`, each variation is a card of its own instead of a button.
export function screenSections(screens, every, makeOne) {
  var sections = new Map();
  screens.forEach(function(screen) {
    if (!sections.has(screen.section)) sections.set(screen.section, []);
    var units = !every ? [screen] : screen.variants.map(function(v) {
      return Object.assign({}, screen, {
        id: screen.id + ':' + v.label, variants: [v],
        title: screen.variants.length > 1 ? screen.title + ' · ' + v.label : screen.title
      });
    });
    sections.get(screen.section).push(...units.map(makeOne));
  });
  return Array.from(sections, function(s) { return { title: s[0], cards: s[1] }; });
}

// The row that switches a card's variation, or null where there is only one.
export function variantRow(screen, onPick) {
  if (screen.variants.length < 2) return null;
  return pickRow('View', screen.variants.map(function(v) { return [v.label, v.label]; }), onPick);
}
