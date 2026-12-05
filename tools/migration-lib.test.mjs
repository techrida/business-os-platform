// Run: node --test tools/migration-lib.test.mjs
// The pure rules of tools/migration-lib.mjs. Only A1 and A6 part 2 read the real repository, and only to read it.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  blockProblems,
  fileProblems,
  formatJournal,
  insertEntry,
  modeForBranch,
  parseNameStatus,
  pinProblems,
  rebuildJournal,
  syncProblems,
  unitProblems,
} from './migration-lib.mjs';

const dbRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'db');
const realBlocks = () => JSON.parse(readFileSync(join(dbRoot, 'migration-blocks.json'), 'utf8'));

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
const BASE_FILES = ['0238_old_a.sql', '0239_old_b.sql'];

/** Asserts `fn` throws an error whose message contains `text`. */
const throwsWith = (fn, text) =>
  assert.throws(fn, (error) => {
    assert.ok(error.message.includes(text), `"${error.message}" should contain "${text}"`);
    return true;
  });
/** Asserts `problems` holds exactly one message and that it contains `text`. */
const one = (problems, text) => {
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.ok(problems[0].includes(text), `"${problems[0]}" should contain "${text}"`);
};

test('blockProblems accepts the committed ledger', () => {
  assert.deepEqual(blockProblems(realBlocks()), []);
});

test('blockProblems reports a bad ledger', () => {
  one(blockProblems([]), 'non-empty array');
  one(blockProblems([...BLOCKS.slice(0, 3), BLOCKS[4], BLOCKS[3]]), 'not after the row before it');
  one(
    blockProblems([
      BLOCKS[0],
      { from: 300, to: 305, owner: 'a' },
      { from: 305, to: 309, owner: 'b' },
    ]),
    'not after the row before it',
  );
  const below = blockProblems([BLOCKS[0], { from: 250, to: 260, owner: 'a' }]);
  assert.equal(below.length, 2, JSON.stringify(below));
  assert.ok(below.some((problem) => problem.includes('starts at 0300 or higher')));
  one(blockProblems([{ from: 300, to: 300, owner: 'x-t01' }]), 'row 0 must be');
});

test('insertEntry stamps a P7 entry from its number and inserts it in number order', () => {
  const j = baseJournal();
  insertEntry(j, '0520_c', BLOCKS);
  insertEntry(j, '0300_a', BLOCKS);
  const third = insertEntry(j, '0301_b', BLOCKS);
  assert.deepEqual(j.entries, [
    ...baseJournal().entries,
    p7(300, '0300_a'),
    p7(301, '0301_b'),
    p7(520, '0520_c'),
  ]);
  assert.deepEqual(third, p7(301, '0301_b'));
  assert.deepEqual(Object.keys(third), ['idx', 'version', 'when', 'tag', 'breakpoints']);
});

test('insertEntry gives a hotfix number the next released values, before every P7 entry', () => {
  const j = baseJournal();
  insertEntry(j, '0300_a', BLOCKS);
  const added = insertEntry(j, '0240_fix', BLOCKS);
  assert.deepEqual(
    j.entries.map((e) => e.tag),
    ['0238_old_a', '0239_old_b', '0240_fix', '0300_a'],
  );
  assert.deepEqual(added, entry(139, 1783000000186, '0240_fix'));
});

test('insertEntry refuses a number or a tag it must not add', () => {
  const refuses = (journal, tag, text) => {
    const before = structuredClone(journal.entries);
    throwsWith(() => insertEntry(journal, tag, BLOCKS), text);
    assert.deepEqual(journal.entries, before);
  };
  refuses(baseJournal(), '0400_x', 'outside every block');
  refuses(baseJournal(), '0100_x', 'outside every block');
  refuses(baseJournal(), '0320_x', 'spare block');
  refuses(baseJournal(), '0239_old_b', 'already in the journal');
  const withA = baseJournal();
  withA.entries.push(p7(300, '0300_a'));
  refuses(withA, '0300_other', 'already used by 0300_a');
  const badMerge = baseJournal();
  badMerge.entries.push(entry(139, 1783000000186, '0520_c'));
  refuses(badMerge, '0300_a', 'out of order');
});

test('rebuildJournal gives the same journal twice and keeps the released part byte for byte', () => {
  const j = baseJournal();
  j.entries.push(entry(139, 1783000000186, '0520_c'));
  const files = [...BASE_FILES, '0520_c.sql', '0300_a.sql'];
  const r1 = rebuildJournal(j, files, BLOCKS);
  const r2 = rebuildJournal(r1, files, BLOCKS);
  assert.deepEqual(r1.entries, [...baseJournal().entries, p7(300, '0300_a'), p7(520, '0520_c')]);
  assert.equal(formatJournal(r2), formatJournal(r1));
  assert.equal(r1.entries[0], j.entries[0]);

  const migrations = join(dbRoot, 'migrations');
  const raw = readFileSync(join(migrations, 'meta/_journal.json'), 'utf8');
  const realFiles = readdirSync(migrations).filter((name) => name.endsWith('.sql'));
  const rebuilt = rebuildJournal(JSON.parse(raw), realFiles, realBlocks());
  const out = formatJournal(rebuilt);
  const END = '"tag": "0239_portal_avatar_permission",\n      "breakpoints": true\n    }';
  assert.notEqual(raw.indexOf(END), -1);
  const cut = raw.indexOf(END) + END.length;
  assert.equal(out.slice(0, cut), raw.slice(0, cut));
  for (const position of [32, 33]) {
    assert.match(rebuilt.entries[position].tag, /^0037_/);
    assert.equal(rebuilt.entries[position].when, 1783000000037);
  }
});

test('rebuildJournal refuses what it cannot fix', () => {
  const refuses = (files, text) =>
    throwsWith(() => rebuildJournal(baseJournal(), files, BLOCKS), text);
  refuses([...BASE_FILES, '0240_hot.sql'], '0240_hot.sql has no journal entry');
  refuses(['0239_old_b.sql'], '0238_old_a is in the journal but has no file');
  refuses([...BASE_FILES, '0300_a.sql', '0300_b.sql'], 'also used by 0300_a.sql');
  refuses([...BASE_FILES, '0400_x.sql'], 'outside every block');
  refuses([...BASE_FILES, '0320_x.sql'], 'spare block');
  refuses([...BASE_FILES, 'Bad-Name.sql'], 'must be named');
});

test('pinProblems reports unpinned, changed and missing files', () => {
  assert.deepEqual(
    pinProblems(
      { 'a.sql': '1', 'b.sql': '2', 'gone.sql': '9' },
      { 'a.sql': '1', 'b.sql': 'X', 'new.sql': '3' },
    ),
    { unpinned: ['new.sql'], changed: ['b.sql'], missing: ['gone.sql'] },
  );
  assert.deepEqual(pinProblems({ 'a.sql': '1' }, { 'a.sql': '1' }), {
    unpinned: [],
    changed: [],
    missing: [],
  });
});

test('modeForBranch reads the unit or the sync from a branch name', () => {
  assert.deepEqual(modeForBranch('kuu/sync-main-v0.5.9'), { mode: 'sync' });
  assert.deepEqual(modeForBranch('kuu/p7-x-t01-rls-foundation'), { mode: 'unit', unit: 'x-t01' });
  assert.deepEqual(modeForBranch('kuu/p7-f03-gl-core'), { mode: 'unit', unit: 'f03' });
  assert.deepEqual(modeForBranch('kuu/p7-x-p10-platform-wire'), { mode: 'unit', unit: 'x-p10' });
  assert.deepEqual(modeForBranch('kuu/p7-f03'), { mode: 'unit', unit: 'f03' });
  for (const branch of ['kuu/release-p7-gate', 'kuu/p7-wire-nav', 'main', '', undefined]) {
    assert.deepEqual(modeForBranch(branch), { mode: 'all' }, String(branch));
  }
});

test('unitProblems keeps a unit inside its own block', () => {
  const added = [{ status: 'A', file: '0520_c.sql' }];
  assert.deepEqual(unitProblems(added, BLOCKS, 'f03'), []);
  const wrongUnit = unitProblems(added, BLOCKS, 'x-t01');
  one(wrongUnit, '0520_c.sql');
  assert.ok(wrongUnit[0].includes('0300 to 0300'), wrongUnit[0]);
  one(unitProblems(added, BLOCKS, 'x-p02'), 'has no migration block');
  assert.deepEqual(
    unitProblems(
      [
        { status: 'M', file: '0239_old_b.sql' },
        { status: 'D', file: '0300_a.sql' },
      ],
      BLOCKS,
      'f03',
    ),
    [],
  );
  one(unitProblems([{ status: 'A', file: '0240_fix.sql' }], BLOCKS, 'f03'), '0520 to 0524');
  const twoRows = [...BLOCKS, { from: 600, to: 604, owner: 'f03' }];
  assert.deepEqual(unitProblems([{ status: 'A', file: '0601_x.sql' }], twoRows, 'f03'), []);
});

test('syncProblems lets only pinned hotfix files arrive from main', () => {
  const manifest = { '0240_fix.sql': 'h' };
  assert.deepEqual(syncProblems([{ status: 'A', file: '0240_fix.sql' }], manifest), []);
  one(syncProblems([{ status: 'A', file: '0241_more.sql' }], manifest), 'without a pin');
  const old = syncProblems([{ status: 'A', file: '0222_old.sql' }], manifest);
  assert.equal(old.length, 2, JSON.stringify(old));
  assert.ok(old.some((problem) => problem.includes('0223 to 0299')));
  for (const change of [
    { status: 'A', file: '0300_a.sql' },
    { status: 'M', file: '0520_c.sql' },
    { status: 'D', file: '0520_c.sql' },
  ]) {
    one(syncProblems([change], manifest), 'must not change in a sync');
  }
  assert.deepEqual(syncProblems([{ status: 'M', file: '0239_old_b.sql' }], manifest), []);
});

test('fileProblems and parseNameStatus', () => {
  const files = ['0238_old_a.sql', '0300_a.sql', '0520_c.sql'];
  assert.deepEqual(fileProblems(files, BLOCKS), []);
  one(fileProblems([...files, '0400_x.sql'], BLOCKS), 'outside every block');
  one(fileProblems([...files, '0320_x.sql'], BLOCKS), 'spare block');
  one(fileProblems([...files, '0300_b.sql'], BLOCKS), 'also used by 0300_a.sql');
  assert.deepEqual(
    parseNameStatus(
      'A\tpackages/db/migrations/0520_c.sql\nM\tpackages/db/migrations/meta/_journal.json\nM\tpackages/db/src/x.ts\n',
    ),
    [{ status: 'A', file: '0520_c.sql' }],
  );
});
