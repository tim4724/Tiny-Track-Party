# public/controller/ — the phone

## The rule that outranks everything here

**Nothing in the controller becomes C++. Ever.** Phones stay on this JS
controller on all three TV platforms, so there is no port coming and no shell to
split a decision layer out for. Root rule 2 ("C++ decides, the shell performs")
is about the DISPLAY's stack — do not read it as an invitation to move this
page's decisions behind a wasm seam. Improving the JS here is the permanent
answer, not a stopgap.

The consequence worth internalising: this page has the least conformance cover in
the tree. There are no frozen corpora for it and no bit-exactness gate. What
holds it is `tests/wire-compat.test.js` (real `partyplug/` + these modules
against a modelled relay), the E2E specs, and the gallery scenarios — so a change
here earns its evidence from the real app, not from a replay.

## What lives where

`main.js` is the SESSION: this phone's view of the room (identity, roster, pick,
which screen we belong on) and the routing that holds it in step with the
display's retained snapshot. Everything self-contained sits beside it —
`launcher.js` (the whole Paper Balloon shell contract, so the rest reads as a plain
web page), `modals.js` (the popups plus the ordering rules that only make sense
against each other), `driveSurface.js`, `linkStatus.js`, `resultsBoard.js`,
`prefs.js`, `press.js`, and the pair behind the question a cup ends on:
`raceStats.js` (what this phone saw of its cup) and `feedback.js` (the form,
and the one place anything leaves the phone for a server that is not the
relay). What those two send is the subject of the privacy policy on
paperballoon.games, so a field changes there first.

Add a new concern as its own file. The failure mode this split fixed was
nineteen unrelated concerns sharing one module scope, which is a thing that
regrows one convenient module-level `let` at a time.

## Previews render through the live renderer, never a copy of it

`TestHarness.js` drives one screen from fake data for the gallery. It must
synthesize the INPUT a real screen gets and call the same function the live page
calls. It used to hand-roll its own results markup and had already drifted from
the real board in two places.

That trades a loud failure for a quiet one — a renamed payload field answers a
plainer dressing instead of throwing — so every dressing the harness can reach is
pinned by `tests/e2e/gallery-controller-boards.spec.js`.

## Two things this page is sized and tested against

**Height is the scarce axis, and scarcer than you develop at.** The page is
landscape-only, so its height is a phone's SHORT side minus browser chrome —
under 300px on a small phone with the bar up, where a dev window leaves 390+.
Everything sized here has to survive that. `tests/e2e/controller-short-viewport.spec.js`
measures the fit at the heights that bite; `scripts/lobby-fit-check.mjs` is the
same idea on the width axis.

**It is read on WebKit, and the suite is not.** Every other spec runs on
Chromium while the phones this page is for run iOS Safari, which resolves
intrinsic sizes differently and will not promise `:active` on touch — so the
page paints its own press class beside `:active` (`press.js`), and
`tests/e2e/webkit-controller-layout.spec.js` is the one spec that opens WebKit.
When a defect here is about the ENGINE rather than the logic, that is where it
gets pinned.

Both have already cost shipped bugs; each one's mechanism is commented where it
was fixed, not restated here.

## AirConsole (controller.html)

`controller-airconsole.js` is a classic script only the generated
`controller.html` loads: it re-points `window.PartyConnection` at the adapter
and clears `window.PartyFastlane` before the modules capture them, installs
the AC-backed pref shim, and hands `main.js` the platform surface
(`window.__acController`: ready promise, nickname, SDK haptics). The entry's
`body.airconsole` keeps the phone off the relay even if the SDK fails.
The platform owns navigation and leaving. Load preferences once on ready
and account for a lobby that was already open when they arrived.

**TILT THERE IS THE SDK's `device_motion` RELAY, permanently.** The game is a
cross-origin iframe and no AC embedder delegates the motion sensors to it, so
`DeviceOrientation` never fires. **The relay's `alpha/beta/gamma` are
ORIENTATION ANGLES**, the `DeviceOrientationEvent` triple, whatever the SDK's
JSDoc says ("for gyroscope"): measured on a device, held still at a 65° roll
they read 65 where a rate reads 0, and AirConsole's engineers confirm it. So
`TiltInput.relayOrientation` hands them to the same path a browser's own event
takes. The first relayed sample is also what resolves `motionState` — the
frame's own permission request and settle check (`enableMotion`) are a no-op on AC, because
that sensor is the one AC never feeds: iOS answers `denied`, and the settle
window closes before the relay's first sample (~1.9 s after load on the
device), which is how a live phone once read "Tilt: Not available". Asking the platform for
`allow="accelerometer; gyroscope"` would not end this: WebKit refuses motion in
cross-origin frames outright and never consults `allow`, so iOS needs the relay
whatever AirConsole ships.

**The page can be sideways on the screen.** Where the phone's own screen stays
in portrait, AirConsole turns our landscape frame 90° clockwise with CSS, and
the screen's angle alone names the wrong steering axis. `TiltInput._pageTurned`
adds that quarter turn; it is asked per sample, since an app can go between the
two mid-session. Android's app (5.4 on) relays the browser's own angles, iOS's
app reads the sensor natively.

`npm run build:airconsole -- --debug` builds a `-debug` zip whose phone shows
`ac-debug.js`: what the relay delivers (calls and value changes per second,
gaps, empty readings) and focus. The release zip ships neither the file nor
its tag. Measured so far: AirConsole's iOS app relays about ten value changes
a second (2026-12-18).

No WS ping on AC: AirConsole owns liveness, and a held snapshot retries
HELLO without it. CONTROL keeps the web's 40 ms floor there, and every other
message takes the next CONTROL slot (`InputGate.noteOtherSend`), so the phone
stays inside AC's 25 messages a second. The latency chip stays dark.

## The display is authoritative

The phone renders what the snapshot says and sends requests. Every local change
(car pick, ready flag, mode) is OPTIMISTIC and the next `LOBBY_UPDATE` is the
source of truth; nothing here validates a move on the display's behalf. The
phone bundles no game content — tracks, cars and the livery palette all come from
the display (`MSG.CHOOSER`, once per phone, its revision named by every snapshot),
so a phone can never diverge from a differently-versioned display.
