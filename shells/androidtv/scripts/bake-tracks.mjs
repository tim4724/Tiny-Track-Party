// Android decodes the 800px track at half size even for its largest use.
// Bake that size once with libwebp. Staging needs no image tools on CI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../../public/assets/pit-pass/tracks/', import.meta.url));
const out = fileURLToPath(new URL('../tracks/', import.meta.url));
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const manifest = {};
mkdirSync(out, { recursive: true });
for (const name of readdirSync(source).filter(name => name.endsWith('.webp')).sort()) {
  const input = join(source, name);
  const output = join(out, name);
  execFileSync('cwebp', ['-quiet', '-resize', '400', '354', '-q', '94', '-m', '6', input, '-o', output]);
  manifest[name] = { source: sha(input), baked: sha(output) };
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
