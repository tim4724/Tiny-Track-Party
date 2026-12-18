'use strict';

// The AC entry swaps transports before Net.js captures the globals.
// The entry shows its own error if the transport is unavailable.
if (window.AirConsole && window.AirConsoleAdapter && window.AirConsoleStorage) {
  var airconsole = new AirConsole({
    orientation: AirConsole.ORIENTATION_LANDSCAPE,
    silence_inactive_players: false,
    // The cross-origin frame has no sensor access, so the SDK's relay is the
    // only tilt source: its samples are local postMessages and spend none of
    // the message budget. This is PERMANENT: allow="accelerometer; gyroscope"
    // on AirConsole's frame would fix Chrome only, since WebKit refuses motion
    // in cross-origin frames and never consults `allow` (measured on iOS 18.7).
    // Do not unplug the relay to "test delegation" again; that test is done.
    device_motion: 16
  });

  // AirConsole owns identity. Only device preferences travel with the UID.
  const storage = AirConsoleStorage.install(airconsole, {
    allowlist: [
      'tinytrack_car',
      'tinytrack_input',
      'tinytrack_mode',
      'tinytrack_seen_help'
    ]
  });

  // The host page owns navigation and leaving.
  history.pushState = function () {};

  // No WebRTC fastlane. CONTROL uses the SDK message channel too.
  window.PartyFastlane = null;

  // Only the SDK's original ready requests preferences. Each connection
  // gets the code again, including a retry after the first adapter closed.
  let readyCode;
  const ready = new Promise((resolve) => {
    airconsole.onReady = function (code) {
      readyCode = code;
      // On a controller the SDK appends its own UID to the request.
      try { airconsole.requestPersistentData(); } catch (e) { console.warn('Loading preferences', e); }
      resolve();
    };
  });

  window.PartyConnection = function () {
    const adapter = new AirConsoleAdapter(airconsole, { role: 'controller' });
    airconsole.onReady(readyCode);
    return adapter;
  };

  window.__acController = {
    airconsole,
    ready,
    storage,
    nickname: function () {
      try { return airconsole.getNickname(airconsole.getDeviceId()) || ''; }
      catch (_) { return ''; }
    }
  };

  // FOCUS FREEZES TILT. The AirConsole app's device_motion relay keeps
  // calling onDeviceMotion after focus enters this frame, but with the reading it
  // had at that moment, for the rest of the session: nothing brings it back
  // (handing focus to the parent, blurring, backgrounding the app). Measured on
  // Android 2026-12-17 with a minimal controller; reported to AirConsole. So
  // focus must never enter this frame:
  // - a cancelled pointerdown keeps a tap from focusing anything while its click
  //   still fires (measured: hasFocus stays false, activeElement stays BODY);
  // - programmatic focus is switched off: the popups' focus moves are keyboard
  //   aids, and a phone on AirConsole has no keyboard;
  // - nothing here takes typing (the name comes from the AC profile, and
  //   feedback.js does not ask on AirConsole).
  document.addEventListener('pointerdown', function (e) { e.preventDefault(); }, true);
  HTMLElement.prototype.focus = function () {};

  // Block the long-press menu on car thumbnails. The SDK's
  // -webkit-touch-callout handles iOS.
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);

  // TEMPORARY debug overlay — remove before the AirConsole submission. The SDK
  // relay sometimes delivers only null fields (reported to AirConsole
  // 2026-10-02), and on a real device this readout is the only way to tell that
  // apart from a bug of ours. main.js's onDeviceMotion reports every call here.
  (function () {
    var calls = 0, numeric = 0, last = null, lastKey = '', changedAt = 0;
    window.__acController.noteMotion = function (data) {
      calls++;
      last = data;
      if (data && typeof data.beta === 'number') numeric++;
      var key = JSON.stringify(data);
      if (key !== lastKey) { lastKey = key; changedAt = Date.now(); }
    };
    function fmt(v) { return typeof v === 'number' ? v.toFixed(1) : String(v); }
    document.addEventListener('DOMContentLoaded', function () {
      var box = document.createElement('pre');
      box.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:2147483647;margin:0;'
        + 'padding:2px 6px;font:10px/1.3 monospace;color:#0f0;background:rgba(0,0,0,.7);'
        + 'border-radius:4px;pointer-events:none;white-space:pre';
      document.body.appendChild(box);
      setInterval(function () {
        var p = last || {};
        box.textContent = 'onDeviceMotion ' + calls + ' (numeric ' + numeric + ')\n'
          + 'x ' + fmt(p.x) + ' y ' + fmt(p.y) + ' z ' + fmt(p.z)
          + ' | a ' + fmt(p.alpha) + ' b ' + fmt(p.beta) + ' g ' + fmt(p.gamma) + '\n'
          + 'changed ' + (changedAt ? ((Date.now() - changedAt) / 1000).toFixed(1) + 's ago' : '-')
          + '  hasFocus ' + document.hasFocus();
      }, 250);
    });
  })();
}
