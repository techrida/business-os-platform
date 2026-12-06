// Run: node --test tools/unscoped-query-rule.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';

import { unscopedQueryPlugin } from './eslint/unscoped-query-rule.mjs';

const ROOT = '/repo';
const linter = new Linter({ configType: 'flat', cwd: ROOT });

/** Lints `code` as if it were the API file `file`, with the given baseline sections. */
function lint(code, { file = 'apps/api/src/sample.ts', barePool = {}, noTenant = {} } = {}) {
  const messages = linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { bos: unscopedQueryPlugin },
        rules: {
          'bos/no-bare-pool-statement': ['error', { allowed: barePool }],
          'bos/no-unscoped-query': ['error', { allowed: noTenant }],
        },
      },
    ],
    { filename: `${ROOT}/${file}` },
  );
  assert.deepEqual(ids(messages, null), []);
  return messages;
}
const ids = (messages, ruleId) => messages.filter((m) => m.ruleId === ruleId);
const BARE = 'bos/no-bare-pool-statement';
const TENANT = 'bos/no-unscoped-query';

const CLASS = (body) => `class S { constructor(private readonly db: any) {} m() { ${body} } }`;

test('a statement method on this.db is counted', () => {
  const found = ids(lint(CLASS('return this.db.select().from(x);')), BARE);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /allowed 0 and has 1/);
});

test('execute and transaction on this.db are counted', () => {
  const code = CLASS('this.db.execute(q); return this.db.transaction(async (tx) => tx);');
  assert.equal(ids(lint(code), BARE).length, 2);
});

test('inTransaction(this.db, ...) is counted', () => {
  const code = CLASS('return inTransaction(this.db, async (tx) => tx);');
  assert.equal(ids(lint(code), BARE).length, 1);
});

test('handing this.db to withTx, or another handle, is not counted', () => {
  for (const body of [
    'return withTx(this.db, s, a, async (tx) => tx.select().from(x)); ',
    'return other.db.select().from(x);',
    'return this.database.select().from(x);',
  ]) {
    assert.deepEqual(ids(lint(CLASS(body)), BARE), [], body);
  }
});

test('the relational query API on this.db is counted', () => {
  const code = CLASS('return this.db.query.users.findMany();');
  assert.equal(ids(lint(code), BARE).length, 1);
});

const B2_CODE = CLASS('this.db.execute(q); return this.db.transaction(async (tx) => tx);');

test('a file at its baseline count passes', () => {
  assert.deepEqual(ids(lint(B2_CODE, { barePool: { 'apps/api/src/sample.ts': 2 } }), BARE), []);
});

test('one more than the baseline reports every counted statement', () => {
  const found = ids(lint(B2_CODE, { barePool: { 'apps/api/src/sample.ts': 1 } }), BARE);
  assert.equal(found.length, 2);
  for (const message of found) assert.match(message.message, /allowed 1 and has 2/);
});

test('a baseline count that is too high fails and names the new count', () => {
  const found = ids(lint(B2_CODE, { barePool: { 'apps/api/src/sample.ts': 3 } }), BARE);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /Lower it to 2/);
  assert.match(found[0].message, /section barePool/);
});

test('a baseline entry for a file with no violation fails', () => {
  const found = ids(lint(CLASS('return 1;'), { noTenant: { 'apps/api/src/sample.ts': 1 } }), TENANT);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /Lower it to 0/);
  assert.match(found[0].message, /remove the entry/);
});
