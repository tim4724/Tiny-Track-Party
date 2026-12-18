'use strict';

// The AC entry swaps transports before the display starts the native room.
// The entry shows its own error if the transport is unavailable.
if (window.AirConsole && window.AirConsoleAdapter) {
  var airconsole = new AirConsole({
    orientation: AirConsole.ORIENTATION_LANDSCAPE,
    silence_inactive_players: false
  });

  // Pause can arrive immediately after ready, before the engine has loaded.
  // Pause and an ad can overlap. Only the last release lets play resume.
  const holds = new Set();
  let holdChanged;
  function setHold(reason, on) {
    const wasHeld = holds.size > 0;
    if (on) holds.add(reason);
    else holds.delete(reason);
    const held = holds.size > 0;
    if (held !== wasHeld && holdChanged) holdChanged(held);
  }
  airconsole.onPause = () => setHold('pause', true);
  airconsole.onResume = () => setHold('pause', false);
  airconsole.onAdShow = () => setHold('ad', true);
  airconsole.onAdComplete = () => setHold('ad', false);

  // Screens have no durable identity. Pool the controllers' cup records for
  // this session. Everything else, including mute, resets on the next launch.
  function progressStorage(ac) {
    const key = 'tinytrack_progress';
    const cups = Object.create(null);
    const requested = new Set();
    const uids = () => [...new Set(ac.getControllerDeviceIds().map(id => ac.getUID(id)).filter(Boolean))];
    let saved = null;
    let onLoad = null;
    let loading = 0;
    let pendingSave = false;

    // progression.cc stores 1-based ranks. Stars and locks stay in the engine.
    function merge(value) {
      let record = value;
      if (typeof value === 'string') {
        try { record = JSON.parse(value); } catch { return; }
      }
      if (record?.v !== 1 || !record.cups || typeof record.cups !== 'object' || Array.isArray(record.cups)) return;
      for (const [id, row] of Object.entries(record.cups)) {
        const best = row?.best;
        if (!Number.isInteger(best) || best < 1 || best !== (best | 0)) continue;
        if (!cups[id] || best < cups[id].best) cups[id] = { best };
      }
      saved = JSON.stringify({ v: 1, cups });
    }

    // A phone can join as a cup finishes. Don't overwrite a better result
    // while its read is in flight.
    function flush() {
      if (!pendingSave || loading) return;
      pendingSave = false;
      for (const uid of uids()) {
        try { ac.storePersistentData(key, saved, uid); } catch (e) { console.warn('Saving cup progress', e); }
      }
    }

    ac.onPersistentDataLoaded = function (data) {
      const before = saved;
      for (const entry of Object.values(data || {})) merge(entry?.[key]);
      if (loading) loading--;
      if (onLoad && saved !== before) onLoad();
      flush();
    };
    return {
      getItem(name) { return name === key ? saved : null; },
      setItem(name, value) {
        if (name !== key) return;
        merge(value);
        pendingSave = true;
        flush();
      },
      onLoad(fn) {
        onLoad = fn;
        if (saved) fn();
      },
      requestLoad() {
        const fresh = uids().filter(uid => !requested.has(uid));
        if (!fresh.length) return;
        fresh.forEach(uid => requested.add(uid));
        loading++;
        try { ac.requestPersistentData(fresh); } catch (e) {
          loading--;
          fresh.forEach(uid => requested.delete(uid));
          console.warn('Loading cup progress', e);
        }
      }
    };
  }
  const storage = progressStorage(airconsole);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });

  // AirConsole treats the screen iframe's history.back() as ending the game.
  history.pushState = function () {};
  history.replaceState = function () {};
  history.back = function () {};

  // Show the open seats while the engine loads.
  document.addEventListener('DOMContentLoaded', function () {
    var lobby = document.getElementById('lobby');
    if (lobby) lobby.classList.remove('hidden');
  });

  // The SDK fires ready once. The engine can finish on either side of it.
  let readyCode;
  airconsole.onReady = function (code) { readyCode = code; };

  // DisplayNet publishes the retained room snapshot as C++-composed relay frame
  // TEXT ({"type":"set_state","data":{…}} — see NativePartyConnection.
  // setStateFrame). AirConsole's retained-state primitive takes the data object
  // itself, so unwrap the one envelope key here; the kit adapter stays generic.
  class TTPAirConsoleAdapter extends AirConsoleAdapter {
    setStateFrame(frameText) {
      if (!frameText) return;
      try { this.setState(JSON.parse(frameText).data); } catch (_) { /* a frame C++ built always parses */ }
    }

    // The display's self-heartbeat (the liveness tick in ttp_net.h) addresses
    // slot 0 — itself — and calls its own link down when the relay has not
    // echoed it back within LIVENESS.HEARTBEAT_DEAD_MS. There is no relay here
    // and no link of ours to watch: AirConsole owns the connection and its
    // recovery (the kit's reconnectNow is a no-op), so a "Reconnecting…" overlay
    // could only ever be wrong, and it auto-pauses the race behind it. The kit
    // drops a display's send to slot 0; close the loop in the page instead,
    // asynchronously as a relay echo arrives.
    sendTo(to, data) {
      if (to !== 0) { super.sendTo(to, data); return; }
      var self = this;
      setTimeout(function () { if (self.onMessage) self.onMessage(0, data); }, 0);
    }
  }

  // No WebRTC fastlane on AirConsole (upstream decision, kept): CONTROL falls
  // back to party.sendTo in ControllerNet, and the display's close-fastlane
  // effects land on these no-ops. isOpen=false keeps liveness/latency readings
  // on the transport path; enqueue never answers 'p2p' so nothing waits on it.
  class AirConsoleFastlaneStub {
    constructor() {}
    open() {}
    close() {}
    closeAll() {}
    isOpen() { return false; }
    enqueue() { return 'queued'; }
    handleSignal() { return false; }
  }

  // The platform surface main.js's AC branch reads (the transport half is
  // __acParty below, which is spread straight into DisplayNet's opts).
  window.__acDisplay = {
    storage,
    onHold(fn) {
      holdChanged = fn;
      if (holds.size) fn(true);
    }
  };

  // TEMPORARY debug overlay, with the phone's (controller-airconsole.js): how
  // many steering messages arrive per second and the longest gap between two,
  // to tell AirConsole queueing them from the phone not sending them.
  let windowCount = 0, windowGap = 0, lastAt = 0, readout = '';
  const arrived = [];   // {t, s}: every steering message that arrived, for the graph
  function countSteering() {
    const deliver = airconsole.onMessage;
    airconsole.onMessage = function (from, data) {
      if (data && data.type === 'control') {
        const now = performance.now();
        if (lastAt) windowGap = Math.max(windowGap, now - lastAt);
        lastAt = now;
        windowCount++;
        arrived.push({ t: now, s: data.s });
      }
      deliver(from, data);
    };
  }
  document.addEventListener('DOMContentLoaded', function () {
    const box = document.createElement('pre');
    box.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:2147483647;margin:0;'
      + 'padding:4px 8px;font:14px/1.3 monospace;color:#0f0;background:rgba(0,0,0,.7);'
      + 'border-radius:4px;pointer-events:none;white-space:pre';
    document.body.appendChild(box);
    // The last 3 s of what arrived, -1 at the bottom to 1 at the top: a dot per
    // message, joined as steps (what the TV holds between messages). Compare
    // with the phone's chart of what it sent.
    const cv = document.createElement('canvas');
    cv.width = 450; cv.height = 135;
    cv.style.cssText = 'position:fixed;right:8px;bottom:40px;z-index:2147483647;width:450px;height:135px;'
      + 'background:rgba(0,0,0,.7);border-radius:4px;pointer-events:none';
    document.body.appendChild(cv);
    const g = cv.getContext('2d');
    (function frame() {
      const now = performance.now();
      while (arrived.length && now - arrived[0].t > 3000) arrived.shift();
      const x = (t) => 450 - (now - t) * 0.15;
      const y = (s) => 67 - s * 60;
      g.clearRect(0, 0, 450, 135);
      g.strokeStyle = 'rgba(255,255,255,.25)';
      g.beginPath(); g.moveTo(0, 67); g.lineTo(450, 67); g.stroke();
      g.strokeStyle = '#0f0';
      g.beginPath();
      arrived.forEach((p, i) => {
        if (i) g.lineTo(x(p.t), y(arrived[i - 1].s));
        if (i) g.lineTo(x(p.t), y(p.s)); else g.moveTo(x(p.t), y(p.s));
      });
      if (arrived.length) g.lineTo(450, y(arrived[arrived.length - 1].s));
      g.stroke();
      g.fillStyle = '#ff0';
      arrived.forEach((p) => g.fillRect(x(p.t) - 2, y(p.s) - 2, 4, 4));
      g.fillStyle = '#fff';
      g.font = '13px monospace';
      g.fillText('TV: dots = steering arrived (all phones)', 6, 15);
      requestAnimationFrame(frame);
    })();
    setInterval(function () {
      readout = 'steering recv/s ' + windowCount + '  longest gap ' + Math.round(windowGap) + ' ms';
      box.textContent = readout;
      windowCount = 0; windowGap = 0;
    }, 1000);
  });

  window.__acParty = {
    // Constructed by DisplayNet._connect as `new Impl(url, {clientId})` — both
    // arguments are relay-isms the adapter ignores. A function returning an
    // object satisfies `new`.
    PartyConnectionImpl: function () {
      const adapter = new TTPAirConsoleAdapter(airconsole, {
        role: 'display',
        onReady(code) {
          readyCode = code;
          storage.requestLoad();
        }
      });
      const connected = airconsole.onConnect;
      airconsole.onConnect = function (id) {
        connected(id);
        storage.requestLoad();
      };
      if (readyCode !== undefined) airconsole.onReady(readyCode);
      countSteering();
      return adapter;
    },
    FastlaneImpl: AirConsoleFastlaneStub,
    masterProvider: () => airconsole.getMasterControllerDeviceId() ?? null
  };
}
