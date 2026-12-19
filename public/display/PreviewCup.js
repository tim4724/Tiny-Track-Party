// The chain has no room or relay. Give the preview its own native Grand Prix
// so it can score the actual finishers and ask the same series for the next
// track and final flag. The standalone board cards still use previewBoard.
import { loadNativeRuntime, nativeError } from './nativeRuntime.js';

// The canned podium uses Beach. Keep its scores and swap in the cup and
// sample field selected for review, both here and in the comparison grid.
export function stagePodium(board, cup, place) {
  if (cup) Object.assign(board.series, { cupId: cup.id, cupName: cup.name });
  if (![1, 2, 3, 4].includes(place)) return;
  const humans = board.order.filter(row => !row.ai);
  const drivers = board.order.filter(row => row.ai);
  drivers.splice(place - 1, 0, ...humans);
  board.order = board.order.map((score, i) => {
    const { name, playerId, ai, colorIndex } = drivers[i];
    return { ...score, name, playerId, ai, colorIndex };
  });
}

export async function previewCup(cup, field, firstLeg) {
  const wasm = await loadNativeRuntime();
  const create = wasm.cwrap('ttp_gp_create', 'number', ['string', 'number']);
  const dispose = wasm.cwrap('ttp_gp_dispose', null, ['number']);
  const advance = wasm.cwrap('ttp_gp_advance', null, ['number']);
  const apply = wasm.cwrap('ttp_gp_apply_race', null, ['number', 'string', 'string', 'string']);
  const state = wasm.cwrap('ttp_gp_state_json', 'string', ['number']);
  const info = wasm.cwrap('ttp_ui_series_info_live_json', 'string', ['number', 'number']);
  const roster = JSON.stringify(field);
  let handle = 0;
  return {
    reset() {
      if (handle) dispose(handle);
      handle = create(JSON.stringify(cup), 0);
      if (!handle) throw nativeError('starting the preview cup');
      for (let i = 0; i < firstLeg; i++) advance(handle);
    },
    advance() { advance(handle); },
    finish(results, autoAdvanceMs) {
      apply(handle, JSON.stringify(results), roster, null);
      const series = JSON.parse(info(handle, autoAdvanceMs));
      const { standings } = JSON.parse(state(handle));
      const byId = new Map(results.map(row => [row.playerId, row]));
      const order = standings.map(row => {
        const { rank, finished, time } = byId.get(row.playerId);
        return { ...row, racePlace: rank, finished, time };
      });
      return { over: true, series, order };
    }
  };
}
