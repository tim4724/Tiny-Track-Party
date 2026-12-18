'use strict';

// AirConsole debug overlay, shipped ONLY in `npm run build:airconsole -- --debug`
// (the release zip leaves this file out and controller.html never names it).
// It shows what the SDK's tilt relay actually delivers on this phone, for
// reports to AirConsole: calls and value changes per second, the gaps between
// changes, empty readings, and whether the frame holds focus (focus freezes
// the relay; controller-airconsole.js). Loaded after controller-airconsole.js
// and before main.js, so it can sit between the SDK and main.js's handler.
(function () {
  var ac = window.airconsole;
  if (!ac) return;

  var calls = 0, empty = 0, last = null, lastKey = '', changedAt = 0;
  var secCalls = 0, secChanges = 0, callRate = 0, changeRate = 0;
  var gaps = [];

  function note(data) {
    calls++; secCalls++;
    last = data;
    if (!data || typeof data.beta !== 'number') { empty++; return; }
    var key = data.beta + ',' + data.gamma;
    if (key === lastKey) return;
    lastKey = key;
    var now = performance.now();
    if (changedAt) { gaps.push(now - changedAt); if (gaps.length > 60) gaps.shift(); }
    changedAt = now;
    secChanges++;
  }

  // main.js assigns onDeviceMotion later; keep its handler and see every call.
  var handler = null;
  Object.defineProperty(ac, 'onDeviceMotion', {
    configurable: true,
    get: function () { return function (data) { note(data); if (handler) handler(data); }; },
    set: function (fn) { handler = fn; }
  });

  setInterval(function () {
    callRate = secCalls; changeRate = secChanges;
    secCalls = 0; secChanges = 0;
  }, 1000);

  function fmt(v) { return typeof v === 'number' ? v.toFixed(1) : String(v); }
  function gapStats() {
    if (!gaps.length) return '-';
    var s = gaps.slice().sort(function (a, b) { return a - b; });
    return 'min ' + Math.round(s[0]) + ' median ' + Math.round(s[s.length >> 1])
      + ' max ' + Math.round(s[s.length - 1]) + ' ms';
  }

  // Which way up the page is, and what TiltInput makes of it (window.__tilt).
  function view() {
    var so = screen.orientation || {}, t = window.__tilt;
    return 'screen ' + (so.type || '?') + ' ' + (so.angle === undefined ? '?' : so.angle) + '\u00b0'
      + ' legacy ' + window.orientation + ' | page ' + innerWidth + 'x' + innerHeight
      + (t ? (t._pageTurned() ? ' TURNED by AirConsole' : '') + '\nread as ' + t._screenAngle() + '\u00b0'
        + '  steer ' + t._sensorSteer().toFixed(2) : '');
  }

  document.addEventListener('DOMContentLoaded', function () {
    var box = document.createElement('pre');
    box.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:2147483647;margin:0;'
      + 'padding:2px 6px;font:10px/1.3 monospace;color:#0f0;background:rgba(0,0,0,.75);'
      + 'border-radius:4px;pointer-events:none;white-space:pre-wrap;max-width:70vw';
    document.body.appendChild(box);
    setInterval(function () {
      var p = last || {};
      box.textContent = navigator.userAgent + '\n'
        + 'SDK ' + (document.querySelector('script[src*="airconsole-1."]') || {}).src
          .replace(/.*airconsole-/, '').replace('.js', '')
        + '  device_motion requested every 16 ms\n'
        + 'calls/s ' + callRate + '  value changes/s ' + changeRate
        + '  (total ' + calls + ', empty ' + empty + ')\n'
        + 'gaps between changes: ' + gapStats() + '\n'
        + 'alpha ' + fmt(p.alpha) + ' beta ' + fmt(p.beta) + ' gamma ' + fmt(p.gamma)
        + ' | x ' + fmt(p.x) + ' y ' + fmt(p.y) + ' z ' + fmt(p.z) + '\n'
        // Android's app also relays the browser's untouched angles; iOS's does not.
        + (typeof p.rawBeta === 'number' ? 'raw beta ' + fmt(p.rawBeta) + ' gamma ' + fmt(p.rawGamma) + '\n' : 'no raw angles\n')
        + view() + '\n'
        + 'hasFocus ' + document.hasFocus() + '  active ' + (document.activeElement || {}).tagName;
    }, 250);
  });
})();
