#!/usr/bin/env node
// Pins the sha256 of every migration file that is not pinned yet in packages/db/migrations-pinned.json.
// Run it in the pull request that adds the migration, as its last step: `node tools/pin-migrations.mjs`, then commit
// the manifest. It only ADDS entries. A changed pinned file is a bug to revert, never something to re-pin: migrate.ts
// refuses to run on any database whose ledger holds a hash that no file matches.
// --check writes nothing. It exits 1 when a file is not pinned, a pinned file changed or a pinned file is missing.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pinProblems } from './migration-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'db');
const manifestPath = join(root, 'migrations-pinned.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const files = readdirSync(join(root, 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort();
const hashes = Object.fromEntries(
  files.map((file) => [
    file,
    // The same text and digest drizzle's readMigrationFiles records in the ledger.
    createHash('sha256')
      .update(readFileSync(join(root, 'migrations', file)).toString())
      .digest('hex'),
  ]),
);
const problems = pinProblems(manifest, hashes);
if (process.argv.includes('--check')) {
  const lines = [
    ['unpinned', problems.unpinned],
    ['changed after pinning', problems.changed],
    ['pinned file is missing', problems.missing],
  ].filter(([, names]) => names.length > 0);
  if (lines.length === 0) {
    console.log('every migration is pinned');
  } else {
    for (const [label, names] of lines) console.log(`${label}: ${names.join(', ')}`);
    process.exitCode = 1;
  }
} else {
  for (const name of problems.unpinned) manifest[name] = hashes[name];
  const sorted = Object.fromEntries(
    Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(manifestPath, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(
    problems.unpinned.length === 0 ? 'nothing to pin' : `pinned: ${problems.unpinned.join(', ')}`,
  );
}
