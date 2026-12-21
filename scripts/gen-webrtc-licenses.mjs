// The licence texts owed for the code INSIDE the prebuilt libwebrtc both TV
// apps embed. Neither distribution ships them: the xcframework carries WebRTC's
// own LICENSE and the AAR carries nothing.
//
//   npm run gen:webrtc-licenses      (needs the network; run on a WebRTC bump)
//
// Both shells take their build from webrtc-sdk/webrtc-build, on one release
// branch, so one text covers both. That version names a commit of webrtc-sdk/webrtc, whose
// DEPS pins every library, and each text is read at the revision DEPS names.
// tests/webrtc-licenses.test.js fails when a shell moves to another WebRTC
// branch and this has not been re-run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(ROOT, 'shells', 'licenses', 'webrtc-third-party-LICENSES.txt');

// `file` is a path in the WebRTC checkout. The set is every third_party
// directory with compiled code in the debug symbols the xcframework ships, which
// tests/webrtc-licenses.test.js reads back where the package is on this machine,
// plus what only Android links: the AAR has no symbols, so those are from the
// is_android branches of the BUILD.gn files.
export const WEBRTC_BUNDLED = [
  { name: 'abseil-cpp', file: 'third_party/abseil-cpp/LICENSE' },
  { name: 'boringssl', file: 'third_party/boringssl/src/LICENSE' },
  { name: 'fiat (in boringssl)', file: 'third_party/boringssl/src/third_party/fiat/LICENSE' },
  { name: 'cpu_features (Android only)', file: 'third_party/cpu_features/src/LICENSE' },
  { name: 'dav1d', file: 'third_party/dav1d/libdav1d/COPYING' },
  { name: 'g711', file: 'modules/third_party/g711/LICENSE' },
  { name: 'g722', file: 'modules/third_party/g722/LICENSE' },
  { name: 'jni_zero (Android only)', file: 'third_party/jni_zero/LICENSE' },
  { name: 'libaom', file: 'third_party/libaom/source/libaom/LICENSE' },
  { name: 'vector (in libaom)', file: 'third_party/libaom/source/libaom/third_party/vector/LICENSE' },
  { name: 'libc++, libc++abi and the other LLVM runtimes', file: 'third_party/libc++/src/LICENSE.TXT' },
  { name: 'libsrtp', file: 'third_party/libsrtp/LICENSE' },
  { name: 'libvpx', file: 'third_party/libvpx/source/libvpx/LICENSE' },
  { name: 'libyuv', file: 'third_party/libyuv/LICENSE' },
  { name: 'ooura', file: 'common_audio/third_party/ooura/LICENSE' },
  { name: 'opus', file: 'third_party/opus/src/COPYING' },
  { name: 'perfetto', file: 'third_party/perfetto/LICENSE' },
  { name: 'pffft', file: 'third_party/pffft/LICENSE' },
  { name: 'rnnoise', file: 'third_party/rnnoise/COPYING' },
  { name: 'spl_sqrt_floor', file: 'common_audio/third_party/spl_sqrt_floor/LICENSE' },
  // Not a library: the notice of the fork both builds come from.
  { name: 'changes in the WebRTC fork', file: 'NOTICE' },
];

/// The libwebrtc version each shell pins.
export function shellVersions() {
  const pinned = (rel, re) => {
    const version = re.exec(fs.readFileSync(path.join(ROOT, rel), 'utf8'))?.[1];
    if (!version) throw new Error(`${rel} pins no WebRTC version`);
    return version;
  };
  return {
    androidtv: pinned('shells/androidtv/app/build.gradle.kts', /"io\.github\.webrtc-sdk:android:([\d.]+)"/),
    tvos: pinned('shells/tvos/project.yml', /webrtc-xcframework\s+exactVersion: "([\d.]+)"/),
  };
}

/// `150.7871`: the release branch, which is what fixes the libraries. The last
/// number is only a rebuild of it, so the shells may differ there.
export const branch = (version) => version.split('.').slice(0, 2).join('.');

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

// Where DEPS checks each directory out from: 'third_party/x' -> { repo, rev }.
function parseDeps(deps) {
  const vars = Object.fromEntries([...deps.matchAll(/^ {2}'(\w+)': '([^']*)',$/gm)].map((m) => [m[1], m[2]]));
  const repos = {};
  const entry = /^ {2}'src\/([^']+)':\s*(?:\{\s*'url':\s*)?((?:(?:Var\('\w+'\)|'[^']*')\s*\+?\s*)+),/gm;
  for (const [, dir, expr] of deps.matchAll(entry)) {
    const url = [...expr.matchAll(/Var\('(\w+)'\)|'([^']*)'/g)].map((m) => (m[1] ? vars[m[1]] : m[2])).join('');
    const at = url.lastIndexOf('@');
    if (at > 0) repos[dir] = { repo: url.slice(0, at), rev: url.slice(at + 1) };
  }
  return repos;
}

async function generate() {
  const versions = shellVersions();
  if (branch(versions.androidtv) !== branch(versions.tvos)) {
    throw new Error(`the shells pin different WebRTC branches: ${JSON.stringify(versions)}`);
  }
  const version = versions.tvos;
  const build = await get(`https://raw.githubusercontent.com/webrtc-sdk/webrtc-build/m${version}/VERSION`);
  const commit = /^WEBRTC_COMMIT=([0-9a-f]{40})$/m.exec(build)?.[1];
  if (!commit) throw new Error(`webrtc-build m${version} names no WEBRTC_COMMIT`);
  const webrtc = `https://raw.githubusercontent.com/webrtc-sdk/webrtc/${commit}`;
  const repos = parseDeps(await get(`${webrtc}/DEPS`));

  const parts = [];
  for (const { name, file } of WEBRTC_BUNDLED) {
    // The deepest checkout that holds the file, else WebRTC's own tree.
    const dir = Object.keys(repos).filter((d) => file.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0];
    let text;
    if (dir) {
      const { repo, rev } = repos[dir];
      // Gitiles serves a file as base64.
      text = Buffer.from(await get(`${repo}/+/${rev}/${file.slice(dir.length + 1)}?format=TEXT`), 'base64').toString('utf8');
    } else {
      text = await get(`${webrtc}/${file}`);
    }
    const rule = '='.repeat(72);
    parts.push(`${rule}\n${name}\n${file}\n${rule}\n\n${text.trim()}\n`);
  }
  fs.writeFileSync(OUT, 'The third-party code inside the WebRTC library, one verbatim licence text per\n'
    + `library, as pinned by WebRTC ${version}.\n`
    + `Generated by scripts/gen-webrtc-licenses.mjs; do not edit.\n\n${parts.join('\n')}`);
  console.log(`==> ${parts.length} texts for WebRTC ${version} -> ${path.relative(ROOT, OUT)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await generate();
