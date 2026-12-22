// The phone's results board — ONE renderer shared by the live controller
// (main.js) and the gallery preview (TestHarness), so the two cannot drift. The
// harness used to hand-roll its own twin of this markup, and had already drifted:
// it wrote its own copy strings and its own row classes beside these.
//
// A preview renders through the live renderer, never a copy of it: the harness
// synthesizes a STANDINGS payload and calls the same function the race does.
//
// IT SHOWS ONE PLAYER, ONE RANKING: where YOU came in the race. The full field,
// the cup table and the points that moved it are the TV's story, told there at
// TV size with the totals counting across and the rows re-ranking as they go —
// and everyone in the room is looking at it. Eight rows of small type here
// competed with that screen and lost; the cup standing competed with it worse,
// because printing the new position on four phones the moment the board arrives
// gives away the reveal the TV is still building. What stays is the half the TV
// cannot personalise, plus the controls only this phone has.
import { carImage, trackImage } from '../shared/pitPass.js';
import { cupAward } from '../shared/trackPicker.js';
import { renderWaitNote } from './ui.js';
import { ordinal, pointsLabel } from '../shared/format.js';
const { ROOM_STATE } = window; // protocol.js is a classic script: the page's globals

const el = (id) => document.getElementById(id);

// Render your card + the footer. `data` is the STANDINGS payload as the display
// sends it: { over, series?, settled?, order: [{ playerId, name, colorIndex,
// joining?, ai?, finished?, time?, racePlace?, points?, gained? }] }, and
// `roomState` is the room's, off the same snapshot (see renderFoot).
//
// `settled` arrives only on a cup's LAST board, and only once the TV has
// finished revealing the cup (display main.js showResults). Before it this
// screen is about the race; after it, about the cup — and the title has to move
// with the card, or a phone reading "Beach Cup · Final" over a RACE place tells
// whoever won the last race that they won the cup.
export function renderResultsBoard(data, { model, meId, hostPeerIndex, amHost, liveryOf, roomState }) {
  const s = data.series;
  const cupDone = !!(s && s.final && data.settled);
  const title = el('results-title');
  title.hidden = !s;
  title.textContent = !s ? ''
    : cupDone ? `${s.cupName} · Final`
      : s.endless ? `Race ${s.raceIndex + 1}`                  // endless random: no "of N"
        : `Race ${s.raceIndex + 1} of ${s.raceCount}`;
  el('results').classList.toggle('cup-final', cupDone);
  renderMe(data, meId, cupDone, model);
  renderFoot(data, { hostPeerIndex, amHost, liveryOf, roomState });
}

// WHERE YOU CAME IN THE RACE — one ranking, and deliberately not the cup one.
//
// The cup standing is the TV's to reveal: it counts the points across while the
// rows glide to their new places, and a phone that printed the new position the
// moment the board arrived would spoil that for everyone holding one. The race place
// is the half the TV cannot personalise, it is true the instant you cross the
// line, and being the only number here it can never be read as the other one.
function renderMe(data, meId, cupDone, model) {
  const card = el('result-me');
  const order = data.order || [];
  const idx = order.findIndex((o) => o.playerId === meId);
  const me = idx < 0 ? null : order[idx];
  // Snapshots can repeat while the board is up. Keep the same trophy until
  // this player or the revealed cup changes, and clear it before the next race.
  const won = cupDone && idx === 0 && !me.joining && !me.ai;
  const cupId = won ? (data.series.cupId ?? '') : null;
  const award = el('cup-award');
  if ((award?.dataset.cup ?? null) !== cupId) {
    award?.remove();
    if (won) card.append(cupAward(cupId));
  }
  // A phone with no car this race (spectating, or the display's own host seat)
  // has no placement to report; the TV is showing the board either way.
  card.classList.toggle('hidden', !me);
  const driver = el('results').querySelector('.result-driver');
  driver.textContent = me?.name || '';
  driver.classList.toggle('hidden', !me);
  if (!me) return;
  const art = card.querySelector('.result-art');
  if (art.dataset.car !== String(model)) {
    art.dataset.car = String(model);
    art.replaceChildren(...(model == null ? [] : [carImage(model)]));
  }

  const place = el('result-place');
  const time = el('result-time');
  time.classList.toggle('is-time', !!me.finished && !cupDone && !me.joining);
  if (me.joining) {
    card.classList.remove('result-me--won');
    place.textContent = '–';
    time.textContent = "You're in the next race";
    return;
  }
  // The cup is decided and the TV has said so: report THAT. The board arrives in
  // cup order, so the position in it is the cup finish.
  if (cupDone) {
    card.classList.toggle('result-me--won', won);
    place.textContent = ordinal(idx + 1);
    time.textContent = pointsLabel(me.points || 0);
    return;
  }
  // `racePlace` survives the cup re-sort, so this stays the FINISHING place even
  // when the board it came on is sorted by the cup.
  card.classList.toggle('result-me--won', !!me.finished && me.racePlace === 1);
  place.textContent = me.finished ? ordinal(me.racePlace) : (data.over ? '–' : '…');
  time.textContent = me.finished ? `${me.time.toFixed(1)}s`
    : data.over ? 'DNF' : 'Still racing';
}

// The room can send several snapshots of one intermission. Reuse its image.
function renderNextTrack(series) {
  const panel = el('result-next');
  const id = series?.nextTrackId;
  panel.classList.toggle('hidden', !id);
  if (!id) return;
  panel.querySelector('strong').textContent = series.nextTrackName || '';
  if (panel.dataset.track === id) return;
  panel.dataset.track = id;
  panel.querySelector('img')?.remove();
  const model = trackImage(id);
  if (model) panel.append(model);
}

// Footer: while cars are still out, a waiting note for everyone. Once the race is
// over, the host gets "Next race" during a cup intermission and "New game"
// otherwise; everyone else gets a note. On an intermission the host also gets
// an "End cup" button (#leavecup-btn), which abandons the cup and so sits behind
// a confirm (modals.js) so the board can't be tapped out of a cup by mistake. A playtest showed that leaving only through the next race's
// pause menu reads as "there is no way out". Intermissions auto-advance, so
// non-hosts see "starting soon" rather than a who-to-wait-on name.
//
// `over` alone is not the cue. The board is pushed `over` at the finish flag,
// while the TV runs the field on for the finish flourish, still in PLAYING, and
// refuses SERIES_NEXT until RESULTS. The flag board's cup chip is also composed
// before that race's points bank, so on a cup's last race it still reads as an
// intermission. So every control here is gated on the room state, which rides
// the same snapshot as the board.
//
// A cup's last board also waits for `settled`: "New game" before the TV has
// revealed the winner would take the podium away from the whole room.
function renderFoot(data, { hostPeerIndex, amHost, liveryOf, roomState }) {
  const btn = el('newgame-btn');
  const wait = el('result-wait');
  const s = data.series;
  const landed = !!(data.over && roomState === ROOM_STATE.RESULTS);
  const intermission = !!(s && !s.final && landed);
  const revealing = !!(s && s.final && landed && !data.settled);
  renderNextTrack(intermission ? s : null);
  el('leavecup-btn').classList.toggle('hidden', !(amHost && intermission));
  if (!landed || revealing) {
    btn.classList.add('hidden');
    wait.classList.remove('hidden');
    wait.textContent = revealing ? 'Cup result coming up…' : data.over ? 'Results coming up…' : 'Waiting for the other racers to finish…';
  } else if (amHost) {
    btn.textContent = intermission ? 'Next race' : 'New game';
    btn.classList.remove('hidden');
    wait.classList.add('hidden');
  } else {
    btn.classList.add('hidden');
    wait.classList.remove('hidden');
    if (intermission) {
      wait.textContent = s.nextTrackId ? 'Next race starting soon…' : `Next race starting soon: ${s.nextTrackName || '…'}`;
    } else {
      const host = (data.order || []).find((o) => o.playerId === hostPeerIndex);
      renderWaitNote(wait, { name: host && host.name, color: host && liveryOf(host.colorIndex) }, ' to start a new game…');
    }
  }
}
