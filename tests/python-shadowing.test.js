'use strict';
// The bakes' Python sources (scripts/blender/set_prototypes.py above all) are
// single big modules, where a second top-level def of a name silently replaces
// the first for everything that runs after it. The models already baked look
// fine, so nothing notices until someone re-bakes an unrelated piece and it
// comes out changed or fails. Give a piece's own helper a prefixed name, or
// nest it inside the piece.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

test('no bake script defines a top-level name twice', () => {
  const files = fs.readdirSync(SCRIPTS, { recursive: true }).filter((f) => f.endsWith('.py'));
  assert.ok(files.includes(path.join('blender', 'set_prototypes.py')));
  for (const file of files) {
    const seen = new Map();
    const lines = fs.readFileSync(path.join(SCRIPTS, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const name = /^(?:async\s+)?(?:def|class)\s+(\w+)/.exec(line)?.[1];
      if (!name) return;
      assert.ok(!seen.has(name),
        `scripts/${file}:${i + 1} defines ${name} again (first at line ${seen.get(name)}), which replaces it`);
      seen.set(name, i + 1);
    });
  }
});
