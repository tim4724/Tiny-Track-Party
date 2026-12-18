// The controller's popups and the plumbing they share.
//
// They are deliberately SEPARATE popups with separate triggers: Settings holds
// the steering-mode switch plus the animated how-to-drive demo (auto-shows once
// per device, doubling as the tutorial), while the motion popup is an actionable
// recovery path for a blocked sensor. Collapsing them would mean either nagging
// a working phone with a fix it doesn't need, or burying the fix inside a
// settings card a returning player never re-opens.
//
// The other two are one-tap popups over a screen with nothing else open: the
// stars key on the race page, and the host's leave-cup confirm on the cup
// intermission.
//
// Ordering rules live here rather than at the call sites, because they only make
// sense against each other: the motion popup wins the lobby-entry beat (the two
// must never stack), motion sits above settings for Escape, and a pause closes
// both.
import { motionHelpCopy } from './ui.js';
import { helpSeen, markHelpSeen } from './prefs.js';
import { renderStarsCard } from '../shared/trackPicker.js';

const el = (id) => document.getElementById(id);

let _screens = null;
let _tilt = null;
let _buzz = () => {};
let _playerName = () => 'Racer';
let _getInputMode = () => 'tilt';
let _setInputMode = () => {};
let _isHost = () => false;
let _getSoundOn = () => true;
let _setSoundOn = () => {};
let _getFrameRate = () => null;
let _setHalfRate = () => {};
let _leaveCup = () => {};
let _onModalToggle = () => {};

// True in gallery/scenario mode — auto-popups stay shut there (the harness opens
// the one it's previewing; with no relay, no room snapshot ever arrives anyway).
const inScenario = () => !!new URLSearchParams(location.search).get('scenario');

// While a modal is up, mark the screens behind it inert so a screen reader's
// virtual cursor (and any stray Tab) can't reach the lobby/HUD underneath —
// aria-modal + the keyboard trap only cover sighted keyboard users. inert is
// ignored where unsupported, so this degrades to the trap alone.
function setBackgroundInert(on) {
  for (const k of Object.keys(_screens)) _screens[k].toggleAttribute('inert', on);
}

// Minimal focus trap: keep Tab/Shift+Tab cycling within the open card's VISIBLE
// focusables (a hidden button is in the DOM but offsetParent null — exclude it, or
// Tab lands on something invisible).
function trapTab(overlay, e) {
  if (e.key !== 'Tab') return;
  const f = [...overlay.querySelectorAll('button:not([disabled])')].filter((b) => b.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  // Focus on the dialog itself (modals open that way): the first Tab enters the ring.
  if (!f.includes(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

const restoreFocus = (node) => { if (node && node.focus) node.focus(); };

// ---- Settings popup ----
// Auto-shows ONCE per device on first lobby entry, as "How to drive" (.is-intro):
// the steering choice and the demo only, since the TV's settings mean nothing
// to someone who has not raced yet. The gear buttons (lobby + game) reopen it
// whole, as Settings. _settingsReturnFocus is the element
// focused before opening, so closing returns focus to it.
let _settingsReturnFocus = null;

const settingsOpen = () => !el('settings-overlay').classList.contains('hidden');

// Sync the card to the CURRENT input mode: the Steering row's checked side and
// the .is-buttons class that flips the demo phone, its headline and the legend.
// On a device with no motion sensor (main.js forced buttons) Tilt is disabled
// outright and its small print says why — a pickable-looking Tilt
// would only lead into a recovery popup with no recovery.
function refreshSettingsCard() {
  const buttons = _getInputMode() === 'buttons';
  el('settings-card').classList.toggle('is-buttons', buttons);
  el('input-tilt').setAttribute('aria-checked', String(!buttons));
  el('input-buttons').setAttribute('aria-checked', String(buttons));
  const noTilt = _tilt.motionState === 'unsupported';
  el('input-tilt').disabled = noTilt;
  el('steer-note').textContent = noTilt ? 'not available' : 'recommended';
  // The TV group — the DISPLAY's settings. Every phone sees what they are; only
  // the host's may change them (the display's verdict re-checks, so locking
  // here is UX, not the gate). Sound renders the snapshot's soundOn.
  const locked = !_isHost();
  el('tv-seg').classList.toggle('is-locked', locked);
  for (const id of ['sound-off', 'sound-on', 'rate-full', 'rate-half']) el(id).disabled = locked;
  el('sound-on').setAttribute('aria-checked', String(_getSoundOn()));
  el('sound-off').setAttribute('aria-checked', String(!_getSoundOn()));
  // Graphics exists only where the TV offers it (the snapshot's frameRate);
  // Quality's small print is the TV's own half rate.
  const rate = _getFrameRate();
  el('rate-row').classList.toggle('hidden', !rate);
  if (rate) {
    el('rate-full').setAttribute('aria-checked', String(!rate.half));
    el('rate-half').setAttribute('aria-checked', String(!!rate.half));
    el('rate-half-hz').textContent = `${rate.halfHz} fps`;
  }
}

// The snapshot moved something the open card renders — host handover, or the
// display's own mute button flipping soundOn. No-op while the card is closed
// (openSettings re-syncs anyway).
export function refreshSettingsState({ prefsLoaded = false } = {}) {
  if (!settingsOpen()) return;
  if (prefsLoaded && el('settings-card').classList.contains('is-intro') && helpSeen()) closeSettings();
  else refreshSettingsCard();
}

// motionState moved (main.js onMotionState) — the background delivery verdict,
// or a late sample taking it back. Keep the open card true to it, and close the
// motion popup once there is nothing left for it to fix: a sensor that turned out
// absent has been put on buttons, and its "Allow motion" would only re-ask.
export function refreshMotionState() {
  refreshSettingsState();
  if (motionOpen() && _tilt.motionState === 'unsupported') closeMotionPopup();
}

function openSettings(intro = false) {
  _settingsReturnFocus = document.activeElement;
  el('settings-card').classList.toggle('is-intro', intro);
  setDemoNames(_playerName());   // both demo phones read as "your phone" (livery via --car)
  refreshSettingsCard();
  el('settings-overlay').classList.remove('hidden');
  setBackgroundInert(true);
  // Focus the DIALOG, not a button in it: announced by its title, the trap
  // takes the first Tab inside, and nothing lights up. A seeded button drew
  // Chromium's focus ring whenever no tap came before the open (the launcher's
  // auto-joined first-run card). preventScroll keeps a card taller than the
  // screen opening at its title.
  el('settings-overlay').focus({ preventScroll: true });
  _onModalToggle();
}

function closeSettings() {
  if (window.airconsole && el('settings-card').classList.contains('is-intro')) markHelpSeen();
  el('settings-overlay').classList.add('hidden');
  if (!motionOpen()) setBackgroundInert(false);   // un-inert BEFORE restoring focus
  restoreFocus(_settingsReturnFocus); _settingsReturnFocus = null;
  _onModalToggle();
}

// Both mode cards carry a demo phone, so the name is a class, not an id.
function setDemoNames(name) {
  for (const n of document.querySelectorAll('.phone-name')) n.textContent = name;
}

function maybeAutoShowSettings() {
  if (inScenario() || helpSeen() || settingsOpen()) return;
  openSettings(true);    // show first, THEN stamp — a throw before it shows can't burn the once
  // A late AirConsole read must still be able to tell us this is a
  // returning player. Stamp on dismissal there.
  if (!window.airconsole) markHelpSeen();
}

// ---- Motion-blocked popup ----
// Surfaces when the tilt sensor is blocked (iOS denied), with the live recovery
// path. Auto-shows once per page load on lobby entry while blocked (no nagging
// on every lobby return) — and only in TILT mode: button steering needs no
// sensor, so a buttons phone is never nagged. A page that cannot get tilt at all
// ('unsupported') never qualifies: whoever resolved it also put the phone on
// buttons, and the settings card's Tilt row says why — there is nothing a popup
// could offer, which is why it has no face for that state. Copy
// + action live in ui.js (motionHelpCopy) so they can't drift from the gallery.
let _motionAlertShown = false;
let _motionReturnFocus = null;

const motionOpen = () => !el('motion-overlay').classList.contains('hidden');
const motionBlocked = () => _tilt.motionState === 'denied';

// Populate the popup's title/status/Allow/fix from the resolved state.
function refreshMotionPopup() {
  const copy = motionHelpCopy(_tilt.motionState);
  if (!copy.show) return;          // granted — popup shouldn't be up; guard anyway
  el('motion-title').textContent = copy.title;
  el('motion-status').textContent = copy.status;
  const allow = el('motion-allow');
  allow.classList.toggle('hidden', !copy.allow);
  allow.disabled = false; allow.textContent = copy.allowText;
  const fix = el('motion-fix');
  if (copy.fix) { fix.classList.remove('hidden'); fix.innerHTML = copy.fix; }
  else fix.classList.add('hidden');
}

function openMotionPopup() {
  _motionReturnFocus = document.activeElement;
  refreshMotionPopup();
  el('motion-overlay').classList.remove('hidden');
  setBackgroundInert(true);
  el('motion-overlay').focus({ preventScroll: true });
  _onModalToggle();
}

function closeMotionPopup() {
  el('motion-overlay').classList.add('hidden');
  if (!settingsOpen()) setBackgroundInert(false);
  restoreFocus(_motionReturnFocus); _motionReturnFocus = null;
  _onModalToggle();
}

function maybeShowMotionAlert() {
  if (inScenario() || _motionAlertShown || motionOpen() || !motionBlocked()) return;
  _motionAlertShown = true;
  openMotionPopup();
}

// ---- Stars popup ----
// Opened only by a tap on the race page's star count, so it never competes for
// the lobby-entry beat. It takes the progress and catalogue at open time; a
// cup banks between races, never while the lobby is up.
let _starsReturnFocus = null;

const starsOpen = () => !el('stars-overlay').classList.contains('hidden');

export function openStarsPopup(progress, catalog) {
  _starsReturnFocus = document.activeElement;
  renderStarsCard({ countEl: el('stars-count'), rulesEl: el('stars-rules'),
    unlockEl: el('stars-unlock'), progress, catalog });
  el('stars-overlay').classList.remove('hidden');
  setBackgroundInert(true);
  el('stars-overlay').focus({ preventScroll: true });
  _onModalToggle();
}

function closeStarsPopup() {
  el('stars-overlay').classList.add('hidden');
  setBackgroundInert(false);
  restoreFocus(_starsReturnFocus); _starsReturnFocus = null;
  _onModalToggle();
}

// ---- Leave-cup confirm ----
// Opened by the host's mid-cup "New game" on the intermission board or the
// pause menu.
// The screen that asked leaving (the next race starting, the cup ending, the
// pause lifting) closes it, since what it asks about is gone — see
// closeLeaveCupPopup's callers in main.js and pauseMenu.js.
let _leaveCupReturnFocus = null;

const leaveCupOpen = () => !el('leavecup-overlay').classList.contains('hidden');

export function openLeaveCupPopup() {
  _leaveCupReturnFocus = document.activeElement;
  el('leavecup-overlay').classList.remove('hidden');
  setBackgroundInert(true);
  el('leavecup-overlay').focus({ preventScroll: true });
  _onModalToggle();
}

export function closeLeaveCupPopup() {
  if (!leaveCupOpen()) return;
  el('leavecup-overlay').classList.add('hidden');
  setBackgroundInert(false);
  restoreFocus(_leaveCupReturnFocus); _leaveCupReturnFocus = null;
  _onModalToggle();
}

// ---- the rules that only make sense against each other ----

// On reaching the lobby: if tilt is the mode and the sensor is blocked, the
// actionable motion popup wins the beat (so the two never stack); otherwise
// teach the controls once. A blocked player still gets the intro later — once
// motion is sorted, this runs again with the seen flag still unset.
export function onEnterLobby() {
  if (inScenario()) return;
  if (_getInputMode() === 'tilt' && motionBlocked()) maybeShowMotionAlert();
  else maybeAutoShowSettings();
}

// Pause is authoritative and must win the screen; leaving the room must not
// strand a popup over the name screen. Both want the same thing: whatever is up,
// close it.
export function closeAnyModal() {
  if (settingsOpen()) closeSettings();
  if (motionOpen()) closeMotionPopup();
  if (starsOpen()) closeStarsPopup();
  closeLeaveCupPopup();
}

// Whether any popup is up — the shell's system-back sync reads this (an open
// dialog is what back should close, even mid-race).
export function anyModalOpen() { return settingsOpen() || motionOpen() || starsOpen() || leaveCupOpen(); }

// Close the topmost popup, report whether one was there — the shell's
// window.PaperBalloon.back handler (motion sits above settings, so it goes first;
// the stars and leave-cup popups each open from one tap on a screen with no
// other popup, so they never stack with anything).
export function closeTopModal() {
  if (motionOpen()) { closeMotionPopup(); return true; }
  if (settingsOpen()) { closeSettings(); return true; }
  if (starsOpen()) { closeStarsPopup(); return true; }
  if (leaveCupOpen()) { closeLeaveCupPopup(); return true; }
  return false;
}

export function initModals({ screens, tilt, buzz, playerName, getInputMode, setInputMode,
                             isHost, getSoundOn, setSoundOn, getFrameRate, setHalfRate,
                             leaveCup, onModalToggle }) {
  _screens = screens; _tilt = tilt; _buzz = buzz; _playerName = playerName;
  if (getInputMode) _getInputMode = getInputMode;
  if (setInputMode) _setInputMode = setInputMode;
  if (isHost) _isHost = isHost;
  if (getSoundOn) _getSoundOn = getSoundOn;
  if (setSoundOn) _setSoundOn = setSoundOn;
  if (getFrameRate) _getFrameRate = getFrameRate;
  if (setHalfRate) _setHalfRate = setHalfRate;
  if (leaveCup) _leaveCup = leaveCup;
  if (onModalToggle) _onModalToggle = onModalToggle;

  el('settings-btn').addEventListener('click', () => { _buzz('tap'); openSettings(); });
  el('settings-btn-game').addEventListener('click', () => { _buzz('tap'); openSettings(); });
  el('settings-done').addEventListener('click', () => { _buzz('tap'); closeSettings(); });
  el('settings-overlay').addEventListener('keydown', (e) => trapTab(el('settings-overlay'), e));

  // The Steering row. Picking Tilt (re-)requests motion permission INSIDE
  // this tap (the iOS gesture rule); if the sensor stays blocked, surface the
  // recovery popup right away rather than letting the player discover it
  // mid-race. Picking Buttons needs nothing from the platform.
  el('input-buttons').addEventListener('click', () => {
    if (_getInputMode() === 'buttons') return;
    _buzz('tap');
    _setInputMode('buttons');
    refreshSettingsCard();
  });
  el('input-tilt').addEventListener('click', async () => {
    if (_getInputMode() === 'tilt') return;
    _buzz('tap');
    _setInputMode('tilt');
    refreshSettingsCard();
    if (_tilt.motionState !== 'granted') {
      // A sensor that turns out absent is put back on buttons by main.js's
      // onMotionState, a moment after this resolves.
      await _tilt.enableMotion();
      refreshSettingsCard();
      if (motionBlocked()) openMotionPopup();
    }
  });

  // Off / On — optimistic like every lobby control: send, render, and let the
  // next LOBBY_UPDATE (the display echoes soundOn) be the truth. A tap on the
  // picked one is a no-op.
  const pickSound = (on) => {
    if (_getSoundOn() === on) return;
    _buzz('tap');
    _setSoundOn(on);
    refreshSettingsCard();
  };
  el('sound-off').addEventListener('click', () => pickSound(false));
  el('sound-on').addEventListener('click', () => pickSound(true));

  // Performance / Quality — the same optimistic shape; a tap on the picked one is a no-op.
  const pickRate = (half) => {
    const rate = _getFrameRate();
    if (!rate || !!rate.half === half) return;
    _buzz('tap');
    _setHalfRate(half);
    refreshSettingsCard();
  };
  el('rate-full').addEventListener('click', () => pickRate(false));
  el('rate-half').addEventListener('click', () => pickRate(true));

  el('stars-done').addEventListener('click', () => { _buzz('tap'); closeStarsPopup(); });
  el('stars-overlay').addEventListener('keydown', (e) => trapTab(el('stars-overlay'), e));

  el('leavecup-cancel').addEventListener('click', () => { _buzz('tap'); closeLeaveCupPopup(); });
  el('leavecup-confirm').addEventListener('click', () => { _buzz('tap'); closeLeaveCupPopup(); _leaveCup(); });
  el('leavecup-overlay').addEventListener('keydown', (e) => trapTab(el('leavecup-overlay'), e));

  el('motion-done').addEventListener('click', () => { _buzz('tap'); closeMotionPopup(); });
  el('motion-overlay').addEventListener('keydown', (e) => trapTab(el('motion-overlay'), e));
  // The in-race "tilt is off" chip reopens the recovery popup (its only fix path,
  // since players have no keyboard fallback).
  el('motion-tip').addEventListener('click', () => {
    _buzz('tap');
    // On AirConsole the frame never asks for the sensor (the SDK relay is the
    // sensor), so the popup's Allow and Reload could only loop. A chip up there
    // means the relay is sending no tilt, and buttons are the one fix this page
    // owns.
    if (window.airconsole) { _setInputMode('buttons'); return; }
    openMotionPopup();
  });
  if (window.airconsole) el('motion-tip').textContent = 'AirConsole sends no tilt. Tap for buttons.';

  // Primary recovery button — what it DOES depends on the resolved state (see
  // motionHelpCopy's `action`). Once iOS has denied, re-calling requestPermission()
  // resolves 'denied' silently (no prompt), so 'denied' RELOADS instead: the next
  // Join re-raises the prompt (name is restored from localStorage). 'unknown'
  // (gallery / pre-prompt) is the only state where a fresh request can still
  // prompt — there we (re-)call enableMotion() within this gesture and confirm a
  // grant in place.
  el('motion-allow').addEventListener('click', async () => {
    _buzz('tap');
    if (motionHelpCopy(_tilt.motionState).action === 'reload') { location.reload(); return; }
    const btn = el('motion-allow');
    btn.disabled = true; btn.textContent = 'Asking…';
    // Allowed but silent is caught after this resolves: refreshMotionState
    // closes the popup when the phone falls back to buttons.
    await _tilt.enableMotion();
    if (_tilt.motionState === 'granted') {
      el('motion-title').textContent = 'Motion access on';
      el('motion-status').textContent = 'Tilt to steer is ready.';
      btn.classList.add('hidden');
      el('motion-fix').classList.add('hidden');
    } else {
      refreshMotionPopup();   // now 'denied' → button flips to "Reload & ask again"
    }
  });

  // Escape closes whichever modal is up (motion sits above settings — close it first).
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (motionOpen()) { e.preventDefault(); e.stopPropagation(); closeMotionPopup(); }
    else if (settingsOpen()) { e.preventDefault(); e.stopPropagation(); closeSettings(); }
    else if (starsOpen()) { e.preventDefault(); e.stopPropagation(); closeStarsPopup(); }
    else if (leaveCupOpen()) { e.preventDefault(); e.stopPropagation(); closeLeaveCupPopup(); }
  });
}
