// Public API surface test: enumerate the exports of dist/index.js and compare against a checked-in
// snapshot (test/api-surface.json). Adding/removing a public export fails this test until the snapshot
// is intentionally updated — enforcing the stability contract instead of merely documenting it.
// Regenerate intentionally:  node e2e/update-api-surface.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshotPath = path.join(here, 'api-surface.json');

test('public API surface matches the checked-in snapshot', async () => {
  const mod = await import('../dist/index.js');
  const actual = Object.keys(mod).sort();
  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')).exports;

  const added = actual.filter((k) => !snapshot.includes(k));
  const removed = snapshot.filter((k) => !actual.includes(k));

  assert.deepEqual(added, [], `unexpected NEW public exports (update snapshot intentionally): ${added.join(', ')}`);
  assert.deepEqual(removed, [], `public exports REMOVED (breaking change): ${removed.join(', ')}`);
  assert.deepEqual(actual, snapshot, 'API surface drift');
});
