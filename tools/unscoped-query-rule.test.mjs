// Run: node --test tools/unscoped-query-rule.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
  const found = ids(
    lint(CLASS('return 1;'), { noTenant: { 'apps/api/src/sample.ts': 1 } }),
    TENANT,
  );
  assert.equal(found.length, 1);
  assert.match(found[0].message, /Lower it to 0/);
  assert.match(found[0].message, /remove the entry/);
});

const IMPORTS =
  "import { quotations, quotationLines, scoped } from '@bos/db';\nimport { and, eq, inArray } from 'drizzle-orm';\n";

test('a select with only an id condition is counted', () => {
  const code = `${IMPORTS}export const f = (tx, id) => tx.select().from(quotations).where(eq(quotations.id, id));`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('scoped(scope).where names the tenant', () => {
  const code = `${IMPORTS}export const f = (tx, s, id) => tx.select().from(quotations).where(scoped(s).where(quotations, eq(quotations.id, id)));`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('a tenantId condition names the tenant', () => {
  const code = `${IMPORTS}export const f = (tx, s, id) => tx.select().from(quotations).where(and(eq(quotations.tenantId, s.tenantId), eq(quotations.id, id)));`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('scopeWhereFor and purchaseRequestScopeWhere name the tenant', () => {
  for (const condition of [
    "scopeWhereFor(p, quotations, 'x')",
    "purchaseRequestScopeWhere(p, 'x')",
  ]) {
    const code = `${IMPORTS}export const f = (tx, p) => tx.select().from(quotations).where(${condition});`;
    assert.deepEqual(ids(lint(code), TENANT), [], condition);
  }
});

test('a const condition that names the tenant is followed', () => {
  const code = `${IMPORTS}export const f = (tx, s) => { const cond = scoped(s).where(quotations); return tx.select().from(quotations).where(cond); };`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('a condition passed in as a parameter is counted', () => {
  const code = `${IMPORTS}export const f = (tx, cond) => tx.select().from(quotations).where(cond);`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('update without a tenant is counted', () => {
  const code = `${IMPORTS}export const f = (tx, id) => tx.update(quotations).set({ note: 'x' }).where(eq(quotations.id, id));`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('delete without a tenant is counted; with scoped it is not', () => {
  const unscoped = `${IMPORTS}export const f = (tx, id) => tx.delete(quotations).where(eq(quotations.id, id));`;
  const withScope = `${IMPORTS}export const f = (tx, s) => tx.delete(quotations).where(scoped(s).where(quotations));`;
  assert.equal(ids(lint(unscoped), TENANT).length, 1);
  assert.deepEqual(ids(lint(withScope), TENANT), []);
});

test('a select with no where is counted', () => {
  const code = `${IMPORTS}export const f = (tx) => tx.select().from(quotations);`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('$count without a tenant is counted', () => {
  const code = `${IMPORTS}export const f = (tx, id) => tx.$count(quotations, eq(quotations.id, id));`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('$count with scoped is not counted', () => {
  const code = `${IMPORTS}export const f = (tx, s) => tx.$count(quotations, scoped(s).where(quotations));`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('things that are not tables are ignored', () => {
  for (const code of [
    "const quotations = new Map(); export const f = (items, set, h) => { Array.from(items); set.delete(quotations); h.update('x'); quotations.delete(1); };",
    "import type { quotations } from '@bos/db';\nexport const f = (tx) => tx.select().from(quotations);",
  ]) {
    assert.deepEqual(ids(lint(code), TENANT), [], code);
  }
});

test('inserts are not checked', () => {
  const code = `${IMPORTS}export const f = (tx, s) => tx.insert(quotations).values({ ...s, note: 'x' });`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('an unscoped subquery inside a scoped query is counted', () => {
  const code = `${IMPORTS}export const f = (tx, s) => tx.select().from(quotations).where(and(scoped(s).where(quotations), inArray(quotations.id, tx.select({ id: quotationLines.quotationId }).from(quotationLines).where(eq(quotationLines.note, 'x')))));`;
  assert.equal(ids(lint(code), TENANT).length, 1);
});

test('a where after joins is found', () => {
  const code = `${IMPORTS}export const f = (tx, s) => tx.select().from(quotations).innerJoin(quotationLines, eq(quotationLines.quotationId, quotations.id)).where(scoped(s).where(quotations)).limit(1);`;
  assert.deepEqual(ids(lint(code), TENANT), []);
});

test('the baseline names existing API files with positive counts', () => {
  const baseline = JSON.parse(
    readFileSync(new URL('./eslint/unscoped-baseline.json', import.meta.url), 'utf8'),
  );
  const repoRoot = new URL('../', import.meta.url);
  assert.deepEqual(Object.keys(baseline), ['barePool', 'noTenant']);
  for (const [section, entries] of Object.entries(baseline)) {
    const keys = Object.keys(entries);
    assert.deepEqual(
      keys,
      [...keys].sort((a, b) => a.localeCompare(b)),
      `${section} is sorted`,
    );
    for (const [file, count] of Object.entries(entries)) {
      assert.ok(file.startsWith('apps/api/src/'), `${section}: ${file} is API code`);
      assert.ok(!file.endsWith('.test.ts'), `${section}: ${file} is not a test file`);
      assert.ok(existsSync(new URL(file, repoRoot)), `${section}: ${file} exists`);
      assert.ok(Number.isInteger(count) && count >= 1, `${section}: ${file} has a positive count`);
    }
  }
});
