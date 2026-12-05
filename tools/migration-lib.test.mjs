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
