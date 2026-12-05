#!/usr/bin/env node
// Adds the journal entry of a new migration file to packages/db/migrations/meta/_journal.json.
//
//   node tools/migration-append.mjs packages/db/migrations/0520_my_change.sql
//   node tools/migration-append.mjs 0520_my_change.sql --dry-run
//   node tools/migration-append.mjs --rebuild
//
// A file numbered 0300 or higher belongs to a unit's block in packages/db/migration-blocks.json. Its entry gets
// `idx` = the file number and `when` = 1783000001000 + the file number, and is inserted in number order, so two
// branches that add migrations never stamp the same values. A file numbered 0240 to 0299 (a correction on the
// released line) gets the next `idx` and `when` after the last entry below 0300 and goes before every entry numbered
// 0300 or higher. Entries below 0300 are never rewritten.
// --rebuild writes the part of the journal numbered 0300 or higher again from the files on disk. Use it after a merge
// conflict in the journal: keep one side's journal, then run it.
// It refuses a file that is not in packages/db/migrations, a name that is not `<NNNN>_<name>.sql`, an empty file, a
// tag that is already journaled, a number outside every block and a number in a spare block.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  blockProblems,
  formatJournal,
  insertEntry,
  MIGRATION_FILE_NAME,
  numberOf,
  P7_FIRST_NUMBER,
  rebuildJournal,
} from './migration-lib.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(repoRoot, 'packages/db/migrations');
const journalPath = join(migrationsDir, 'meta/_journal.json');
const blocksPath = join(repoRoot, 'packages/db/migration-blocks.json');

function fail(message) {
  console.error(`migration-append: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const rebuild = args.includes('--rebuild');
const unknown = args.filter(
  (arg) => arg.startsWith('--') && arg !== '--dry-run' && arg !== '--rebuild',
);
if (unknown.length > 0)
  fail(`unknown option ${unknown.join(' ')}; the options are --dry-run and --rebuild`);
const positional = args.filter((arg) => !arg.startsWith('--'));
const usage =
  'usage: node tools/migration-append.mjs <file.sql> [--dry-run] | --rebuild [--dry-run]';
if (rebuild ? positional.length !== 0 : positional.length !== 1) fail(usage);

let blocks;
try {
  blocks = JSON.parse(readFileSync(blocksPath, 'utf8'));
} catch {
  fail('cannot read packages/db/migration-blocks.json');
}
const problems = blockProblems(blocks);
if (problems.length > 0) fail(problems[0]);

const raw = readFileSync(journalPath, 'utf8');
const journal = JSON.parse(raw);
if (!Array.isArray(journal.entries)) fail('the journal has no entries array');
// Same formatting as drizzle-kit and the existing file: 2 spaces and a final newline.
if (formatJournal(journal) !== raw)
  fail('the journal is not in the standard 2-space format; fix it first');

if (!rebuild) {
  const given = positional[0];
  const candidates = [resolve(given), join(migrationsDir, basename(given))];
  const sqlPath = candidates.find((path) => existsSync(path) && statSync(path).isFile());
  if (sqlPath === undefined) fail(`no such file: ${given}`);
  if (dirname(sqlPath) !== migrationsDir) fail(`${sqlPath} is not inside packages/db/migrations`);

  const file = basename(sqlPath);
  if (!MIGRATION_FILE_NAME.test(file)) fail(`${file} must be named <NNNN>_<snake_case_name>.sql`);
  if (statSync(sqlPath).size === 0) fail(`${file} is empty`);
  const tag = file.slice(0, -'.sql'.length);

  let entry;
  try {
    entry = insertEntry(journal, tag, blocks);
  } catch (error) {
    fail(error.message);
  }
  if (dryRun) {
    console.log(`migration-append: would add ${JSON.stringify(entry)}`);
  } else {
    writeFileSync(journalPath, formatJournal(journal));
    console.log(`migration-append: added idx ${entry.idx}, when ${entry.when}, tag ${tag}`);
  }
} else {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  let next;
  try {
    next = rebuildJournal(journal, files, blocks);
  } catch (error) {
    fail(error.message);
  }
  const text = formatJournal(next);
  const count = next.entries.filter((entry) => numberOf(entry.tag) >= P7_FIRST_NUMBER).length;
  if (text === raw) {
    console.log(
      `migration-append: the journal is already in order (${count} entries from 0300 on)`,
    );
  } else if (dryRun) {
    console.log(`migration-append: would rewrite the journal from 0300 on (${count} entries)`);
  } else {
    writeFileSync(journalPath, text);
    console.log(`migration-append: rewrote the journal from 0300 on (${count} entries)`);
  }
}
