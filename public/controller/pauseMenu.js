// The pause menu over the race. The display is authoritative over the paused
// state; the phone requests a change and follows the snapshot's `paused`, which
// every snapshot repeats, so only a CHANGE does anything here. While paused the
// overlay covers the screen, so the pause button is disabled. The menu holds the
// only way out of a race, so it also opens, and closes, for a display that does
// not answer (PAUSE_ANSWER_MS).
//
// The phone that asked for the pause gets its choices at once. Every other
// phone, and all of them when the TV paused, gets the frost at once and the
// choices only after PAUSE_ARM_MS: a thumb mid-press on ITEM or BRAKE when
// someone else's pause lands must hit the frost, not Leave game.
//
// Continue and Leave game are everyone's. The middle button is the host's only
// (the display refuses it from anyone else, ttp_net_controller_action), and
// while a series runs it asks first through the intermission's own confirm,
// because abandoning a series loses its points.
import { bindDriveMenu, closeAnyModal, openLeaveCupPopup, closeLeaveCupPopup, trapTab, restoreFocus } from './modals.js';
import { t } from '../shared/i18n.js';

const { MSG } = window;

const PAUSE_ARM_MS = 800;
const PAUSE_ASK_MS = 3000;   // how long our own PAUSE_GAME counts as "we paused"
const PAUSE_ANSWER_MS = 1000;

const el = (id) => document.getElementById(id);

let _ctx = null;
let _shown = false;
let _askedAt = -Infinity;
let _armTimer = 0;
let _answerTimer = 0;
let _unanswered = false;   // open without the display's word for it
let _returnFocus = null;

// ctx: { send(type), buzz(kind), leave(), inRace(), isHost(), inSeries(), onToggle() }
export function initPauseMenu(ctx) {
  _ctx = ctx;
  const overlay = el('pause-overlay');
  overlay.addEventListener('keydown', e => trapTab(overlay, e));
  bindDriveMenu(el('pause-btn'), () => {
    _askedAt = performance.now();
    _ctx.buzz('tap');
    _ctx.send(MSG.PAUSE_GAME);
    clearTimeout(_answerTimer);
    _answerTimer = setTimeout(() => {
      if (_shown || !_ctx.inRace()) return;
      setPauseOverlay(true);
      _unanswered = true;
    }, PAUSE_ANSWER_MS);
  });
  el('pause-continue').addEventListener('click', () => { _ctx.buzz('tap'); continueRace(); });
  el('pause-newgame').addEventListener('click', () => {
    if (!_ctx.isHost()) return;
    _ctx.buzz('tap');
    if (_ctx.inSeries()) openLeaveCupPopup();
    else _ctx.send(MSG.RETURN_TO_LOBBY);
  });
  // Leaving closes this phone's socket: the race stays paused for everyone
  // else, and the seat stays reserved (rejoin QR) until the lobby.
  el('pause-leave').addEventListener('click', () => _ctx.leave());
}

export function continueRace() {
  _ctx.send(MSG.RESUME_GAME);
  if (_unanswered) setPauseOverlay(false);
}

export function isPauseShown() { return _shown; }

export function renderPauseExit(isHost, inSeries) {
  const exit = el('pause-newgame');
  exit.classList.toggle('hidden', !isHost);
  exit.classList.toggle('btn--danger', inSeries);
  exit.classList.toggle('btn--ghost', !inSeries);
  exit.textContent = t(inSeries ? 'end_cup_everyone' : 'new_game');
  if (inSeries) exit.setAttribute('aria-haspopup', 'dialog');
  else exit.removeAttribute('aria-haspopup');
}

export function setPauseOverlay(on) {
  _unanswered = false;
  if (on) clearTimeout(_answerTimer);
  // the host can change while paused
  if (on) renderPauseExit(_ctx.isHost(), _ctx.inSeries());
  if (on === _shown) return;
  _shown = on;
  const overlay = el('pause-overlay');
  const arming = on && performance.now() - _askedAt >= PAUSE_ASK_MS;
  _askedAt = -Infinity;
  clearTimeout(_armTimer);
  overlay.classList.toggle('pause--arming', arming);
  if (arming) _armTimer = setTimeout(() => {
    overlay.classList.remove('pause--arming');
    if (document.activeElement === overlay) restoreFocus(el('pause-continue'));
  }, PAUSE_ARM_MS);
  // Pause is authoritative and must win the screen: if a popup is open when a
  // pause lands (both sit above the pause overlay), close it so the pause shows.
  // The leave-cup confirm this menu opens goes with the pause.
  if (on) closeAnyModal(); else closeLeaveCupPopup();
  if (on) _returnFocus = document.activeElement;
  overlay.classList.toggle('hidden', !on);
  el('drive-hud').toggleAttribute('inert', on);
  el('pause-btn').disabled = on;
  if (on) restoreFocus(arming ? overlay : el('pause-continue'));
  else { restoreFocus(_returnFocus); _returnFocus = null; }
  _ctx.onToggle();
}
