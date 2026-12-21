// Everything third-party in a built APK is credited on its licenses board, and
// the texts that board opens are in there.
//
//   node shells/androidtv/scripts/check-apk-credits.mjs <apk>
//
// tests/androidtv-legal.test.js reads the DECLARED dependencies. This reads
// what they drag in: the resolved graph for packages, and the APK itself for
// the assets and native libraries an AAR brings along. CI runs it on the APK it
// assembles.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ANDROID_ONLY, texts } from './gen-legal.mjs';

const SHELL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const apk = process.argv[2];
if (!apk) throw new Error('usage: check-apk-credits.mjs <apk>');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });

const graph = run('./gradlew', ['-q', ':app:dependencies', '--configuration', 'releaseRuntimeClasspath'], SHELL);
const packages = new Set([...graph.matchAll(/--- ([\w.-]+:[\w.-]+)/g)].map((m) => m[1]));
if (!packages.size) throw new Error('no packages parsed out of gradlew :app:dependencies');
const covers = ANDROID_ONLY.flatMap((e) => e.covers);
const uncredited = [...packages].filter((p) => !covers.some((c) => p.startsWith(c)));

// Ours are what stage-assets.sh staged and the engine; assets/dexopt is AGP's
// baseline profile.
const staged = new Set(run('find', ['assets'], path.join(SHELL, 'app/src/main')).split('\n'));
const files = new Set(ANDROID_ONLY.flatMap((e) => e.files ?? []));
const entries = run('unzip', ['-Z1', apk]).split('\n').filter((f) => /^(assets|lib)\/.*[^/]$/.test(f));
const strays = entries.filter((f) => !staged.has(f) && !files.has(f) && !files.has(path.basename(f))
  && !f.startsWith('assets/dexopt/') && path.basename(f) !== 'libttp_runtime_android.so');

const missing = Object.keys(texts()).filter((name) => !entries.includes(`assets/legal/${name}`));

for (const name of [...uncredited, ...strays]) console.error(`credited nowhere in gen-legal.mjs: ${name}`);
for (const name of missing) console.error(`not in the APK: assets/legal/${name}`);
if (uncredited.length || strays.length || missing.length) process.exit(1);
console.log(`==> ${packages.size} packages and ${entries.length} APK files, all ours or credited`);
