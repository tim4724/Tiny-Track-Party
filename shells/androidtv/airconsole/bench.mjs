// Paper Balloon vs AirConsole on the TV, same app, same autopiloted race.
//   AC_LINK='<preview link>' node shells/androidtv/airconsole/bench.mjs <arm> [<arm>…]   arm = pb|ac : pin
// Every reading is kept with its age since the race stood up; both arms are
// folded over the SAME window of the race, which opens late enough for an
// AirConsole session to be up (a run whose session was later is reported void).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
const S = process.env.TTP_SERIAL || '192.168.1.150:5555', PKG = 'games.paperballoon.tinytrack';
const FROM = Number(process.env.FROM || 15), TO = Number(process.env.TO || 60);
const adb = (...a) => execFileSync('adb', ['-s', S, ...a], { encoding: 'utf8' });
const prop = (k, v) => adb('shell', 'setprop', k, v === '' ? '""' : String(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const OUT = 'scratch/acbench'; fs.mkdirSync(OUT, { recursive: true });
async function run(arm, pin, n) {
  prop('debug.ttp.scale', pin); prop('debug.ttp.aa', 0); prop('debug.ttp.hz', 0); prop('debug.ttp.perf', 0);
  prop('debug.ttp.vk', 1); prop('debug.ttp.detail', ''); prop('debug.ttp.features', 0);
  adb('logcat', '-c'); adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  let t0 = null, sdk = null; const lines = [], log = [];
  const lc = spawn('adb', ['-s', S, 'logcat', '-v', 'raw', '-s', 'TtpPerf', 'TtpShot', 'AirConsole']);
  let rest = '';
  lc.stdout.on('data', (d) => { const p = (rest + d).split('\n'); rest = p.pop(); for (const l of p) {
    const now = Date.now(); log.push(l);
    if (/^ready bench|ready.*bench/.test(l) && !t0) t0 = now;
    if (l.startsWith('SDK ready')) sdk = now;
    if (l.startsWith('{') && l.includes('"fps"') && t0) lines.push({ at: (now - t0) / 1000, ...JSON.parse(l) });
  } });
  let cmd = `am start -S -n ${PKG}/.MainActivity --es ttpScenario bench --es ttpTrack tidepool --ei ttpPlayers 4`;
  if (arm === 'ac') cmd += ` --es ttpAirConsole 'https://www.airconsole.com/?clientId=androidunity-4.0&partner=airconsole&runtimePlatform=android&androidNativeVersion=4.0&role=screen&${process.env.AC_LINK.split('?')[1]}' --ei ttpAirConsoleLoad 4`;
  adb('shell', cmd);
  let phones = null, plog = '';
  if (arm === 'ac') { await sleep(1500); phones = spawn('node', ['shells/androidtv/airconsole/phones.mjs', '1', '1', '--join']); phones.stdout.on('data', (d) => plog += d); phones.stderr.on('data', (d) => plog += d); }
  for (let i = 0; i < 900 && !t0; i++) await sleep(100);
  if (!t0) { lc.kill(); phones?.kill(); console.log(log.slice(-5)); throw new Error('race never stood up'); }
  while (Date.now() - t0 < TO * 1000 + 500) {
    if (arm === 'ac' && !sdk && Date.now() - t0 > (FROM - 2) * 1000) { lc.kill(); phones.kill(); return { retry: plog }; }
    await sleep(200);
  }
  const mem = adb('shell', `dumpsys meminfo ${PKG} | grep -m1 -E 'TOTAL PSS|TOTAL:'`).match(/(\d{4,})/)?.[1];
  const wv = arm === 'ac' ? adb('shell', "dumpsys meminfo 2>/dev/null | grep -m1 'sandboxed_process'").match(/([\d,]{4,})K/)?.[1].replace(/,/g, '') : 0;
  adb('exec-out', 'true'); fs.writeFileSync(`${OUT}/${n}-${arm}-${pin}.png`, execFileSync('adb', ['-s', S, 'exec-out', 'screencap', '-p'], { maxBuffer: 1e8 }));
  lc.kill(); phones?.kill();
  fs.writeFileSync(`${OUT}/${n}-${arm}-${pin}.json`, JSON.stringify({ sdkAt: sdk && (sdk - t0) / 1000, lines, plog, log: log.filter((l) => !l.startsWith('{')) }));
  const w = lines.filter((l) => l.at >= FROM && l.at < TO);
  return { arm, pin, n, sdkAt: sdk && (sdk - t0) / 1000, mem, wv, w, lines };
}
let n = Number(process.env.N0 || 0);
for (const a of process.argv.slice(2)) {
  const [arm, pin] = a.split(':'); let r; for (let t = 0; t < 3; t++) { r = await run(arm, pin, n++); if (r.retry === undefined) break; console.log('no session in time, again:', r.retry.slice(-200)); }
  if (r.retry !== undefined) continue;
  const w = r.w, ok = arm === 'pb' || (r.sdkAt !== null && r.sdkAt < FROM - 2);
  const v = (g) => w.map(g);
  console.log(`${ok ? '' : 'VOID '}${arm} pin ${pin} | ${w.length} s | lines ${[...new Set(v((l) => l.height))].join('>')} (median ${med(v((l) => l.height))})`
    + ` | fps ${(v((l) => l.fps).reduce((x, y) => x + y, 0) / w.length).toFixed(1)} mean, ${Math.min(...v((l) => l.fps))} worst, ${v((l) => l.fps).filter((x) => x >= 59).length} s at 59+`
    + ` | skipped ${v((l) => l.skips).reduce((x, y) => x + y, 0)} | gpu p50 ${med(w.filter((l) => l.gpu).map((l) => l.gpu.p50)).toFixed(1)} p95 ${med(w.filter((l) => l.gpu).map((l) => l.gpu.p95)).toFixed(1)} ms | cpu p50 ${med(w.filter((l) => l.cpu).map((l) => l.cpu.p50)).toFixed(1)} ms`
    + ` | good/warn/bad ${['good', 'warn', 'bad'].map((x) => w.filter((l) => l.verdict === x).length).join('/')}`
    + ` | app ${Math.round(r.mem / 1024)} MB page ${Math.round(r.wv / 1024)} MB | session ${r.sdkAt?.toFixed(0) ?? '-'} s`);
}
for (const k of ['debug.ttp.scale', 'debug.ttp.vk', 'debug.ttp.features']) prop(k, '');
adb('shell', 'am', 'force-stop', PKG);
process.exit(0);
