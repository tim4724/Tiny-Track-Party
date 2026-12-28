/* global window, document */
// Film the regular display. Keep the relay local to Playwright, seat the
// same two autopiloted drivers as the TV scenarios and use the real controls.
import { displayURL } from './capture.mjs';

export async function prepareTour(page, port, fps) {
  await page.routeWebSocket(/.*/, ws => ws.onMessage(raw => {
    const msg = JSON.parse(raw);
    if (msg.type === 'create') ws.send(JSON.stringify({ type: 'created', room: 'TEST', index: 0 }));
    if (msg.type === 'send' && msg.to === 0) ws.send(JSON.stringify({ type: 'message', from: 0, data: msg.data }));
  }));
  await page.route('**/api/baseurl', route => route.fulfill({ json: { baseUrl: 'https://tinytrack.paperballoon.games' } }));
  await page.goto(displayURL(port));
  await page.waitForFunction(() => window.__net?.roomCode === 'TEST' && window.__scene.sceneBuilt(),
    null, { polling: 100, timeout: 60000 });
  await page.evaluate(async hz => {
    const { loadNativeRuntime } = await import('/display/nativeRuntime.js');
    const { CUPS } = await import('/shared/tracks.js');
    const { benchField } = await import('/display/NativeRaceFlow.js');
    const { previewBoard } = await import('/display/NativeUiModel.js');
    const wasm = await loadNativeRuntime();
    wasm.cwrap('ttp_race_autopilot_players', null, ['number'])(1);
    const cup = CUPS[0], track = cup.tracks[0], net = window.__net;
    const humans = benchField(track, 2, 12).field.filter(p => !p.ai);
    const times = previewBoard('results', track, 2, 12).order;
    const click = id => document.getElementById(id).click();
    window.__scene.setFixedStep(1 / hz);
    let previous, frame, started = false;
    window.__tourStep = async () => {
      const session = window.__session(), series = window.__series();
      const leg = series?.raceIndex;
      const showStandings = series && leg + 2 === series.raceCount;
      const phase = series ? `${net.roomState} ${leg + 1}` : net.roomState;
      frame = phase === previous ? frame + 1 : 0;
      previous = phase;
      const at = seconds => frame === Math.round(seconds * hz);
      if (net.roomState === 'lobby') {
        if (started) return at(2) ? 'done' : 'return';
        if (at(1)) click('newgame-btn');
        humans.forEach(({ name, colorIndex, carIndex, skinIndex }, i) => {
          if (!at(1.35 + i * 0.4)) return;
          net.flow.addPlayer(i + 1, { name, colorIndex, carIndex, skinIndex, ready: i !== 0 });
          if (!i) net.party.onMessage(1, { type: window.MSG.SELECT_MODE, mode: 'cup', cupId: cup.id });
        });
        if (at(2.8)) {
          await window.__startRace();
          started = true;
        }
        return frame < hz ? 'welcome' : 'lobby';
      }
      if (net.roomState === 'playing') {
        if (!leg && at(1.7)) click('pause-btn');
        if (!leg && at(3)) click('pause-continue');
        const final = leg + 1 === series.raceCount;
        if (at(!leg ? 5 : final ? 4 : showStandings ? 3 : 0.1)) {
          // Leave one CPU racing on the final, so the fade exercises a
          // batched finish, not just the case where every car is home.
          // Use seat order, independent of the previous race's finish grid.
          const ids = [...window.__scene.cars.keys()].sort((a, b) => Number(typeof a === 'string') - Number(typeof b === 'string'));
          // Mia finishes fourth and Theo takes the cup lead during the count.
          if (showStandings) ids.splice(3, 0, ids.shift());
          ids.slice(0, final ? -1 : ids.length).forEach((id, i) => session.forceFinish(id, times[i].time));
        }
        if (session.paused) return 'paused';
        if (final && document.querySelector('.cell-label.is-finished')) return 'finished';
      }
      if (net.roomState === 'results') {
        if (!showStandings && at(series.finished ? 4.8 : 0.1)) click('results-newgame');
        if (showStandings && document.querySelector('.res-pts')?.textContent) return 'standings';
        if (document.getElementById('results').classList.contains('is-podium')) return 'podium';
      }
      return phase;
    };
  }, fps);
}
