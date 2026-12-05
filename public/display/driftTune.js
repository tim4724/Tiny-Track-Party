// Playtest sliders for a player's slide (?drifttune=1). Each one sets the sim
// through ttp_debug_drift_tune (game.h DriftTune), and the start lean also goes
// to the phones, which tell a drift tap from a brake by it. The charge rows
// show only with the exit boost on (?driftboost=1). Remembered in this
// browser; Reset puts the shipped values back.

const STORE = 'ttp.driftTune';
const RESEND_MS = 2000;   // a phone that joins or reconnects hears it within this

// [key, label, min, max, step]
const ROWS = [
  ['start', 'Start lean', 0.05, 1, 0.01],
  ['speed', 'Start speed (× top)', 0, 1, 0.05],
  ['end', 'End lean', 0, 0.5, 0.01],
  ['graceMs', 'End grace ms', 0, 1500, 10],
  ['tight', 'Turn extra', 0, 1, 0.01],
  ['pow', 'Turn curve', 0, 4, 0.1],
  ['chargeFrom', 'Charge from lean', 0, 1, 0.01],
  ['chargeFull', 'Full charge lean', 0, 1, 0.01]
];
const CHARGE = ['chargeFrom', 'chargeFull'];

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}

function save(t) {
  try { localStorage.setItem(STORE, JSON.stringify(t)); } catch { /* private window */ }
}

// tune(patch) sets and answers the tuning in force; sendStart(lean) tells the phones.
export function mountDriftTune({ tune, sendStart, boost }) {
  const rows = ROWS.filter(([key]) => boost || !CHARGE.includes(key));
  let t = tune({ reset: true, ...load() });
  const panel = document.createElement('details');
  panel.className = 'drift-tune';
  panel.open = true;
  panel.innerHTML = '<summary>Drift tuning</summary>';
  const inputs = {};
  const outs = {};
  for (const [key, label, min, max, step] of rows) {
    const row = document.createElement('label');
    row.innerHTML = `<span>${label}</span><output></output>`;
    const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step });
    input.addEventListener('input', () => apply({ [key]: Number(input.value) }));
    row.append(input);
    panel.append(row);
    inputs[key] = input;
    outs[key] = row.querySelector('output');
  }
  const formula = document.createElement('p');
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Reset' });
  reset.addEventListener('click', () => { t = tune({ reset: true }); save({}); paint(); sendStart(t.start); });
  panel.append(formula, reset);
  document.body.append(panel);

  function paint() {
    for (const [key] of rows) {
      inputs[key].value = t[key];
      outs[key].textContent = key === 'graceMs' ? Math.round(t[key]) : t[key].toFixed(2);
    }
    const at = (lean) => (1 + t.tight * lean ** t.pow).toFixed(2);
    formula.textContent = `turn × (1 + ${t.tight.toFixed(2)} · |lean|^${t.pow.toFixed(1)}): ` +
      `×${at(0.5)} at half lean, ×${at(1)} at full` +
      (boost ? `. Boost charge: none under ${t.chargeFrom.toFixed(2)}, full rate from ${t.chargeFull.toFixed(2)}` : '');
  }

  function apply(patch) {
    t = tune(patch);
    const kept = load();
    save({ ...kept, ...patch });
    paint();
    if ('start' in patch) sendStart(t.start);
  }

  paint();
  sendStart(t.start);
  setInterval(() => sendStart(t.start), RESEND_MS);
}
