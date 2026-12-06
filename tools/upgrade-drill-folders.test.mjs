// Run: node --test tools/upgrade-drill-folders.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  insertSorted,
  madeUpMigrations,
  numberOf,
  splitEntries,
  writeFolders,
} from './upgrade-drill-folders.mjs';

const TAGS = ['0001_a', '0239_b', '0240_c', '0300_d', '0301_e'];
const entry = (tag, i) => ({ idx: i, version: '7', when: 1000 + i, tag, breakpoints: true });
const ENTRIES = TAGS.map(entry);

/** A source migrations folder with the five entries, and an empty folder to write into. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-drill-folders-'));
  const source = join(dir, 'source');
  mkdirSync(join(source, 'meta'), { recursive: true });
  const journal = { version: '7', dialect: 'postgresql', entries: ENTRIES };
  writeFileSync(join(source, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  for (const tag of TAGS) writeFileSync(join(source, `${tag}.sql`), `SELECT '${tag}';\n`);
  return { source, out: join(dir, 'out') };
}

const journalOf = (folder) =>
  JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8'));
const tagsOf = (folder) => journalOf(folder).entries.map((e) => e.tag);
const sqlOf = (folder, tag) => readFileSync(join(folder, `${tag}.sql`), 'utf8');

test('numberOf reads the four digits and refuses a bad tag', () => {
  assert.equal(numberOf('0299_x'), 299);
  assert.throws(() => numberOf('x_0299'), /bad migration tag: x_0299/);
});

test('splitEntries puts 0240 to 0299 in hotfix and 0300 up in p7', () => {
  const { base, hotfix, p7 } = splitEntries(ENTRIES);
  assert.deepEqual(
    base.map((e) => e.tag),
    ['0001_a', '0239_b'],
  );
  assert.deepEqual(
    hotfix.map((e) => e.tag),
    ['0240_c'],
  );
  assert.deepEqual(
    p7.map((e) => e.tag),
    ['0300_d', '0301_e'],
  );
});

test('insertSorted places an entry by its number and refuses a duplicate', () => {
  const placed = insertSorted(ENTRIES, entry('0299_z', 9));
  assert.deepEqual(
    placed.map((e) => e.tag),
    ['0001_a', '0239_b', '0240_c', '0299_z', '0300_d', '0301_e'],
  );
  assert.equal(ENTRIES.length, 5);
  assert.throws(
    () => insertSorted(ENTRIES, entry('0240_c', 9)),
    /tag already in the journal: 0240_c/,
  );
});

test('the real tree gives hotfix-first, p7-first and full', () => {
  const { source, out } = fixture();
  assert.deepEqual(writeFolders({ source, out }), ['hotfix-first', 'p7-first', 'full']);
  const expected = {
    'hotfix-first': ['0001_a', '0239_b', '0240_c'],
    'p7-first': ['0001_a', '0239_b', '0300_d', '0301_e'],
    full: TAGS,
  };
  for (const [name, tags] of Object.entries(expected)) {
    const folder = join(out, name);
    assert.deepEqual(tagsOf(folder), tags, name);
    for (const tag of tags) assert.equal(sqlOf(folder, tag), sqlOf(source, tag), `${name}/${tag}`);
  }
});

test('made-up agree and differ add the same two tags with different hotfix text', () => {
  const texts = {};
  for (const flavour of ['agree', 'differ']) {
    const { source, out } = fixture();
    assert.deepEqual(writeFolders({ source, out, madeUp: flavour }), [
      'hotfix-first',
      'p7-first',
      'full',
    ]);
    assert.deepEqual(tagsOf(join(out, 'hotfix-first')), [
      '0001_a',
      '0239_b',
      '0240_c',
      '0299_drill_made_up_hotfix',
      '0300_d',
      '0301_e',
    ]);
    assert.deepEqual(tagsOf(join(out, 'p7-first')), [...TAGS, '0338_drill_made_up_p7']);
    assert.deepEqual(tagsOf(join(out, 'full')), [
      '0001_a',
      '0239_b',
      '0240_c',
      '0299_drill_made_up_hotfix',
      '0300_d',
      '0301_e',
      '0338_drill_made_up_p7',
    ]);
    texts[flavour] = sqlOf(join(out, 'full'), '0299_drill_made_up_hotfix');
  }
  assert.notEqual(texts.agree, texts.differ);
  assert.match(texts.differ, /drill_made_up_roles/);
});

test('made-up policy writes one folder with the policy migration last', () => {
  const { source, out } = fixture();
  assert.deepEqual(writeFolders({ source, out, madeUp: 'policy' }), ['policy']);
  const folder = join(out, 'policy');
  assert.deepEqual(tagsOf(folder), [...TAGS, '0339_drill_made_up_tenant_policy']);
  assert.equal(
    sqlOf(folder, '0339_drill_made_up_tenant_policy').trim(),
    "SELECT app.enable_tenant_rls('app.drill_made_up_policy_target');",
  );
  assert.equal(existsSync(join(out, 'full')), false);
});

test('a made-up entry follows the journal rule', () => {
  const { source, out } = fixture();
  writeFolders({ source, out, madeUp: 'agree' });
  const entries = journalOf(join(out, 'p7-first')).entries;
  const made = entries.find((e) => e.tag === '0338_drill_made_up_p7');
  const last = ENTRIES.at(-1);
  assert.equal(made.idx, 338);
  assert.equal(made.when, 1783000001338);
  assert.equal(made.version, last.version);
  assert.equal(made.breakpoints, last.breakpoints);
  assert.equal(madeUpMigrations('agree').length, 2);
});

test('the command exits 2 on a usage error and 1 when a folder exists', () => {
  const script = fileURLToPath(new URL('./upgrade-drill-folders.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const out = join(mkdtempSync(join(tmpdir(), 'upgrade-drill-folders-cli-')), 'out');
  assert.equal(run().status, 2);
  assert.equal(run('--out', out, '--made-up', 'nope').status, 2);
  assert.equal(run('--out', out, '--made-up', 'policy').status, 0);
  const again = run('--out', out, '--made-up', 'policy');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^upgrade-drill-folders: /m);
});

test('made-up grant writes one folder with the lookup migration last', () => {
  const { source, out } = fixture();
  assert.deepEqual(writeFolders({ source, out, madeUp: 'grant' }), ['grant']);
  const folder = join(out, 'grant');
  const { entries } = journalOf(folder);
  assert.deepEqual(
    entries.map((e) => e.tag),
    [...TAGS, '0337_drill_made_up_lookup'],
  );
  assert.equal(entries.at(-1).idx, 337);
  assert.equal(entries.at(-1).when, 1783000001337);
  assert.equal(
    sqlOf(folder, '0337_drill_made_up_lookup').trim(),
    'CREATE TABLE "app"."drill_made_up_lookup" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid());',
  );
});
