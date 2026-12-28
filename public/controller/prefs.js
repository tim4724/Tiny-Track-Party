// Everything this phone remembers between visits. One file because they share
// one hazard: localStorage THROWS on access in Safari private mode, so every
// read and write is wrapped and every read has a fallback. A preference that
// cannot be stored must cost the convenience and nothing else — never the page.
//
// The launcher's injected identity deliberately does NOT come through here: it
// belongs to the shell, not to the device, and persisting it would leak into the
// name the standalone browser offers (CONTRACT.md §1). See launcher.js.

const NAME_KEY = 'tinytrack_name';
const MODE_KEY = 'tinytrack_mode';     // host's last pick, JSON {mode, cupId?, randomRaces?}
const CAR_KEY = 'tinytrack_car';       // last-picked car model index
const PAINT_KEY = 'tinytrack_paint';   // last-picked colour, JSON {colorIndex}
const SKINS_KEY = 'tinytrack_skins';   // the skin each car was last given, JSON {model id: skinIndex}
const HELP_SEEN_KEY = 'tinytrack_seen_help';
const INPUT_KEY = 'tinytrack_input';   // steering input mode: 'tilt' (default) | 'buttons'
const FEEDBACK_SENT_KEY = 'tinytrack_feedback_sent';
const SEAT_KEY = 'tinytrack_seat';     // the last seat held, JSON {room, index}
const PAGE_KEY = 'tinytrack_active_page';  // latest successful join in this browser

const read = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
const remove = (k) => { try { localStorage.removeItem(k); } catch (_) {} };

export const storedName = () => read(NAME_KEY) || '';
export const saveName = (n) => write(NAME_KEY, n);

export const storedCarIndex = () => {
  const v = parseInt(read(CAR_KEY), 10);
  return Number.isInteger(v) ? v : null;
};
export const saveCarIndex = (i) => write(CAR_KEY, String(i));

export const storedPaint = () => {
  try { return JSON.parse(read(PAINT_KEY)) || {}; } catch (_) { return {}; }
};
export const savePaint = (paint) => write(PAINT_KEY, JSON.stringify(paint));

export const storedSkins = () => {
  try { return JSON.parse(read(SKINS_KEY)) || {}; } catch (_) { return {}; }
};
export const saveSkins = (skins) => write(SKINS_KEY, JSON.stringify(skins));

export const storedSeat = () => {
  try { return JSON.parse(read(SEAT_KEY)); } catch (_) { return null; }
};
export const saveSeat = (seat) => write(SEAT_KEY, JSON.stringify(seat));

// A disconnected tab misses the relay's "replaced" close. Remember one
// successful join so it can also check after being frozen by the browser.
// The relay clientId stays private, and this never changes the QR claim.
export function claimPage(room, index, page) {
  if (!page) return null;
  const claim = JSON.stringify({ room, index, page });
  write(PAGE_KEY, claim);
  if (read(PAGE_KEY) !== claim) return null;  // storage unavailable or full
  return () => {
    try {
      const owner = JSON.parse(read(PAGE_KEY));
      return owner?.room === room && owner.index === index &&
        typeof owner.page === 'string' && owner.page !== page;
    } catch (_) { return false; }
  };
}

export const helpSeen = () => read(HELP_SEEN_KEY) === '1';
export const markHelpSeen = () => write(HELP_SEEN_KEY, '1');

// Kept so a phone that leaves and joins back onto the same board is not asked
// twice. That board only ever stands in RESULTS, so feedback.js resetFeedback
// drops the flag on any other room state.
export const feedbackSent = () => read(FEEDBACK_SENT_KEY) === '1';
export const markFeedbackSent = () => write(FEEDBACK_SENT_KEY, '1');
export const clearFeedbackSent = () => remove(FEEDBACK_SENT_KEY);

// Steering input mode — anything but the literal 'buttons' is tilt, so a
// corrupted value degrades to the default rather than to a surprise.
export const storedInputMode = () => (read(INPUT_KEY) === 'buttons' ? 'buttons' : 'tilt');
export const saveInputMode = (m) => write(INPUT_KEY, m === 'buttons' ? 'buttons' : 'tilt');

export const saveMode = (m) => write(MODE_KEY, JSON.stringify(m));
// A stored pick the CALLER still has to validate against the live catalogue
// (main.js modeInCatalog): cups churn, a progress reset re-locks one, and a
// phone that last raced when the picker offered exact single tracks has a
// `{mode:'track'}` in here that nothing can pick any more.
export function storedMode() {
  try { const v = JSON.parse(read(MODE_KEY) || 'null'); if (v && v.mode) return v; } catch (_) {}
  return null;
}
