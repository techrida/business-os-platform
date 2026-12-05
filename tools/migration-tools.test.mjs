// Run: node --test tools/migration-tools.test.mjs
// Runs the real migration-append, pin-migrations and check-migration-blocks files on a throwaway copy of the tree.
// The tools find the repository from their own location, so a copy under a temporary folder works on the copy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REAL_TOOLS = dirname(fileURLToPath(import.meta.url));
const TOOL_FILES = [
  'migration-lib.mjs',
  'migration-append.mjs',
  'pin-migrations.mjs',
  'check-migration-blocks.mjs',
];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

const BLOCKS = [
  { from: 240, to: 299, owner: 'main' },
  { from: 300, to: 300, owner: 'x-t01' },
  { from: 301, to: 301, owner: 'x-s03' },
  { from: 316, to: 339, owner: 'platform-spare' },
  { from: 520, to: 524, owner: 'f03' },
];
const entry = (idx, when, tag) => ({ idx, version: '7', when, tag, breakpoints: true });
const baseJournal = () => ({
  version: '7',
  dialect: 'postgresql',
  entries: [entry(137, 1783000000184, '0238_old_a'), entry(138, 1783000000185, '0239_old_b')],
});
const p7 = (number, tag) => entry(number, 1783000001000 + number, tag);
const asText = (journal) => `${JSON.stringify(journal, null, 2)}\n`;

const JOURNAL = 'packages/db/migrations/meta/_journal.json';
const migrations = (dir) => join(dir, 'packages/db/migrations');
const journalText = (dir) => readFileSync(join(dir, JOURNAL), 'utf8');
const writeJournal = (dir, journal) => writeFileSync(join(dir, JOURNAL), asText(journal));

/** A temporary tree with the tools, the ledger BLOCKS, an empty manifest and two released migrations. */
const makeTree = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tools'));
  mkdirSync(join(migrations(dir), 'meta'), { recursive: true });
  for (const file of TOOL_FILES) {
    if (existsSync(join(REAL_TOOLS, file)))
      copyFileSync(join(REAL_TOOLS, file), join(dir, 'tools', file));
  }
  writeFileSync(
    join(dir, 'packages/db/migration-blocks.json'),
    `${JSON.stringify(BLOCKS, null, 2)}\n`,
  );
  writeFileSync(join(dir, 'packages/db/migrations-pinned.json'), '{}\n');
  sql(dir, '0238_old_a.sql');
  sql(dir, '0239_old_b.sql');
  writeJournal(dir, baseJournal());
  return dir;
};
const run = (dir, script, ...args) => {
  const result = spawnSync('node', [join(dir, 'tools', script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env,
  });
  return { ...result, out: `${result.stdout}${result.stderr}` };
};
const sql = (dir, name) => writeFileSync(join(migrations(dir), name), 'SELECT 1;\n');
const tags = (dir) => JSON.parse(journalText(dir)).entries.map((e) => e.tag);
const git = (dir, ...args) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
const must = (dir, ...args) => {
  const r = git(dir, ...args);
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r;
};
/** Asserts the exit status and, when given, a text the output contains. */
const expectRun = (result, status, text) => {
  assert.equal(result.status, status, result.out);
  if (text !== undefined) assert.ok(result.out.includes(text), result.out);
};
const append = (dir, file) => expectRun(run(dir, 'migration-append.mjs', file), 0);
const commitAll = (dir, message) => {
  must(dir, 'add', '-A');
  must(dir, 'commit', '-q', '-m', message);
};

test('migration-append inserts P7 entries in number order and refuses a number outside a block', (t) => {
  const dir = makeTree(t);
  for (const file of ['0520_c.sql', '0300_a.sql', '0301_b.sql']) sql(dir, file);
  for (const file of ['0520_c.sql', '0301_b.sql', '0300_a.sql']) append(dir, file);
  assert.deepEqual(tags(dir), ['0238_old_a', '0239_old_b', '0300_a', '0301_b', '0520_c']);
  const entries = JSON.parse(journalText(dir)).entries;
  assert.deepEqual(entries.slice(0, 2), baseJournal().entries);
  assert.deepEqual(entries.slice(2), [p7(300, '0300_a'), p7(301, '0301_b'), p7(520, '0520_c')]);
  const saved = journalText(dir);
  sql(dir, '0521_d.sql');
  expectRun(run(dir, 'migration-append.mjs', '0521_d.sql', '--dry-run'), 0, 'would add');
  assert.equal(journalText(dir), saved);
  sql(dir, '0320_e.sql');
  expectRun(run(dir, 'migration-append.mjs', '0320_e.sql'), 1, 'spare block');
  sql(dir, '0400_f.sql');
  expectRun(run(dir, 'migration-append.mjs', '0400_f.sql'), 1, 'outside every block');
  expectRun(run(dir, 'migration-append.mjs', '0300_a.sql'), 1, 'already in the journal');
  assert.equal(journalText(dir), saved);
});

test('--rebuild writes the journal from 0300 on from the files and gives the same journal twice', (t) => {
  const dir = makeTree(t);
  sql(dir, '0300_a.sql');
  sql(dir, '0520_c.sql');
  const badMerge = baseJournal();
  badMerge.entries.push(entry(139, 1783000000186, '0520_c'));
  writeJournal(dir, badMerge);
  const base = asText(baseJournal());
  const releasedText = base.slice(0, base.indexOf('}', base.indexOf('"0239_old_b"')) + 1);
  const before = journalText(dir);
  expectRun(run(dir, 'migration-append.mjs', '--rebuild', '--dry-run'), 0);
  assert.equal(journalText(dir), before);
  expectRun(run(dir, 'migration-append.mjs', '--rebuild'), 0);
  assert.deepEqual(tags(dir), ['0238_old_a', '0239_old_b', '0300_a', '0520_c']);
  assert.ok(journalText(dir).startsWith(releasedText));
  const saved = journalText(dir);
  expectRun(run(dir, 'migration-append.mjs', '--rebuild'), 0, 'already in order');
  assert.equal(journalText(dir), saved);
  sql(dir, '0240_hot.sql');
  expectRun(run(dir, 'migration-append.mjs', '--rebuild'), 1, '0240_hot.sql has no journal entry');
  assert.equal(journalText(dir), saved);
});

test('pin-migrations --check exits 1 for an unpinned, a changed and a missing file', (t) => {
  const dir = makeTree(t);
  const check = () => run(dir, 'pin-migrations.mjs', '--check');
  let r = check();
  assert.equal(r.status, 1, r.out);
  assert.ok(r.stdout.includes('unpinned: 0238_old_a.sql, 0239_old_b.sql'), r.out);
  r = run(dir, 'pin-migrations.mjs');
  assert.equal(r.status, 0, r.out);
  assert.ok(r.stdout.includes('pinned: 0238_old_a.sql, 0239_old_b.sql'), r.out);
  r = check();
  assert.equal(r.status, 0, r.out);
  assert.ok(r.stdout.includes('every migration is pinned'), r.out);
  appendFileSync(join(migrations(dir), '0239_old_b.sql'), '-- x\n');
  r = check();
  assert.equal(r.status, 1, r.out);
  assert.ok(r.stdout.includes('changed after pinning: 0239_old_b.sql'), r.out);
  unlinkSync(join(migrations(dir), '0238_old_a.sql'));
  r = check();
  assert.equal(r.status, 1, r.out);
  assert.ok(r.stdout.includes('pinned file is missing: 0238_old_a.sql'), r.out);
});

test('check-migration-blocks holds a unit to its block and a sync to pinned hotfix files', (t) => {
  const dir = makeTree(t);
  must(dir, 'init', '-q', '-b', 'work');
  commitAll(dir, 'base');
  const base = must(dir, 'rev-parse', 'HEAD').stdout.trim();
  const check = (...args) => run(dir, 'check-migration-blocks.mjs', ...args);

  must(dir, 'checkout', '-q', '-b', 'kuu/p7-x-s03-domain-events');
  sql(dir, '0301_b.sql');
  append(dir, '0301_b.sql');
  expectRun(run(dir, 'pin-migrations.mjs'), 0);
  commitAll(dir, 'x-s03 migration');
  expectRun(check(), 0, 'ok (all files)');
  expectRun(check('--unit', 'x-s03', '--base', base), 0, 'ok (unit x-s03)');
  expectRun(check('--unit', 'X-S03', '--base', base), 0);
  const wrongUnit = check('--unit', 'x-t01', '--base', base);
  expectRun(wrongUnit, 1, '0301_b.sql');
  assert.ok(wrongUnit.out.includes('0300 to 0300'), wrongUnit.out);
  expectRun(check('--unit', 'x-p02', '--base', base), 1, 'has no migration block');
  expectRun(check('--branch', 'kuu/p7-x-s03-domain-events', '--base', base), 0);
  expectRun(check('--branch', 'kuu/p7-x-t01-rls-foundation', '--base', base), 1);
  expectRun(check('--branch', 'kuu/release-p7-gate', '--base', base), 0, 'ok (all files)');
  expectRun(check('--branch', '', '--base', '', '--head', ''), 0, 'ok (all files)');
  expectRun(check('--sync', '--base', base), 1, 'must not change in a sync');
  expectRun(check('--unit', 'x-s03'), 2);
  expectRun(check('--sync', '--unit', 'x-s03', '--base', base), 2);
  expectRun(check('--bogus'), 2);
  expectRun(check('--unit', 'x-s03', '--base', 'no-such-ref'), 1, 'cannot diff');

  must(dir, 'checkout', '-q', '-b', 'kuu/sync-main-v0.5.9', base);
  sql(dir, '0240_hot.sql');
  append(dir, '0240_hot.sql');
  assert.equal(JSON.parse(journalText(dir)).entries.at(-1).idx, 139);
  commitAll(dir, 'hotfix from main');
  expectRun(check('--sync', '--base', base), 1, 'without a pin');
  expectRun(run(dir, 'pin-migrations.mjs'), 0);
  commitAll(dir, 'pin the hotfix');
  expectRun(check('--sync', '--base', base), 0, 'ok (sync)');
  expectRun(check('--branch', 'kuu/sync-main-v0.5.9', '--base', base), 0, 'ok (sync)');
});

test('two branches that add migrations merge; entries that land side by side need one --rebuild', (t) => {
  const dir = makeTree(t);
  sql(dir, '0300_a.sql');
  sql(dir, '0520_c.sql');
  append(dir, '0300_a.sql');
  append(dir, '0520_c.sql');
  must(dir, 'init', '-q', '-b', 'work');
  commitAll(dir, 'base');
  const branchWith = (branch, file) => {
    must(dir, 'checkout', '-q', '-b', branch, 'work');
    sql(dir, file);
    append(dir, file);
    commitAll(dir, file);
    must(dir, 'checkout', '-q', 'work');
  };

  branchWith('a', '0301_b.sql');
  branchWith('b', '0521_d.sql');
  must(dir, 'merge', '-q', '--no-edit', 'a');
  must(dir, 'merge', '-q', '--no-edit', 'b');
  assert.deepEqual(tags(dir).slice(-4), ['0300_a', '0301_b', '0520_c', '0521_d']);

  branchWith('c', '0522_e.sql');
  branchWith('d', '0523_f.sql');
  must(dir, 'merge', '-q', '--no-edit', 'c');
  assert.notEqual(git(dir, 'merge', '-q', '--no-edit', 'd').status, 0);
  assert.ok(git(dir, 'status', '--porcelain').stdout.includes(`UU ${JOURNAL}`));
  must(dir, 'checkout', '--ours', JOURNAL);
  expectRun(run(dir, 'migration-append.mjs', '--rebuild'), 0);
  commitAll(dir, 'merge d');
  assert.deepEqual(tags(dir).slice(-4), ['0520_c', '0521_d', '0522_e', '0523_f']);
  expectRun(run(dir, 'migration-append.mjs', '--rebuild'), 0, 'already in order');
});
