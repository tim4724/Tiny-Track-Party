// Relay-link feedback: the full-screen #conn overlay, and the copy for every link
// state. Screen-agnostic on purpose — a dropped link is the same event whether
// the player is in the lobby, driving, or reading the results.
//
// The copy DECISION is separated from showing it (`linkCopy` is pure and returns
// what to show) because the two answers differ by where the player is: the name
// screen has a status line under the form and needs no overlay, while in-room the
// status line is off-screen and the overlay is the only thing they can see.
import { restoreFocus, syncModalBackground, trapTab } from './modals.js';
import { t } from '../shared/i18n.js';

const el = (id) => document.getElementById(id);
let returnFocus = null;
let _onToggle = () => {};

// "Exit to start" is always there: this covers every other way out.
export function showConn({ title, msg, retry }) {
  const overlay = el('conn');
  if (overlay.classList.contains('hidden')) returnFocus = document.activeElement;
  el('conn-title').textContent = title;
  el('conn-msg').textContent = msg || '';
  el('conn-retry').classList.toggle('hidden', !retry);
  overlay.classList.remove('hidden');
  _onToggle();
  syncModalBackground();
  if (!overlay.contains(document.activeElement) || document.activeElement.classList.contains('hidden')) {
    restoreFocus(overlay);
  }
}

export const connShown = () => !el('conn').classList.contains('hidden');

export function hideConn() {
  if (!connShown()) return;
  el('conn').classList.add('hidden');
  _onToggle();
  syncModalBackground();
  restoreFocus(returnFocus);
  returnFocus = null;
}

// Relay error strings (Party-Server) → copy a party guest can act on.
function friendlyRelayError(msg) {
  if (msg === 'Room is full') return t('room_full_text');
  return t('join_failed_text');
}

// What a link state should say: `status` for the name screen's status line,
// `conn` for the in-room overlay (null = this state needs no overlay). Pure.
export function linkCopy(state, info) {
  switch (state) {
    case 'reconnecting': {
      const txt = t('reconnecting_n', { n: Math.min(info.attempt, info.max), of: info.max });
      return { status: txt, conn: { title: t('reconnecting'), msg: txt, retry: false } };
    }
    case 'lost':
      return {
        status: t('connection_lost'),
        conn: { title: t('connection_lost'), msg: t('connection_lost_text'), retry: true }
      };
    // The room is gone for good (host ended the party, or the big screen never
    // came back) — no retry button: reconnecting would only bounce off "Room not
    // found". Exiting to the start screen is the only move left.
    case 'room_closed':
      if (info?.interrupted) return linkCopy('error', 'Room not found');
      return {
        status: t('race_over_status'),
        conn: { title: t('race_over'), msg: t('race_over_text'), retry: false }
      };
    case 'display_gone':
      return {
        status: t('wait_screen'),
        conn: { title: t('wait_screen'), msg: t('wait_screen_text'), retry: false }
      };
    case 'replaced':
      return {
        status: t('other_tab'),
        conn: { title: t('other_tab'), msg: t('other_tab_text'), retry: false }
      };
    case 'error': {
      // On a refused REJOIN the name screen is hidden. main.js presents
      // the overlay only to someone already on an in-room screen.
      // The relay lost the room under a player: the race may be waiting in a new one.
      if (info === 'Room not found') {
        return {
          status: linkCopy('room_closed').status,
          conn: { title: t('connection_lost'), msg: t('rescan_text'), retry: false }
        };
      }
      const status = friendlyRelayError(info);
      const conn = info === 'Room is full'
        ? { title: t('room_full'), msg: status, retry: true }
        : { title: t('join_failed'), msg: status, retry: true };
      return { status, conn };
    }
    default:
      return { status: null, conn: null };
  }
}

export function initLinkStatus({ onRetry, onLeave, onToggle }) {
  _onToggle = onToggle;
  el('conn').addEventListener('keydown', e => trapTab(el('conn'), e));
  el('conn-retry').addEventListener('click', onRetry);
  el('conn-leave').addEventListener('click', onLeave);
}
