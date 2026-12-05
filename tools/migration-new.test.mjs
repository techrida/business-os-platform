// Run: node --test tools/migration-new.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { renderMigration, writeExclusive } from './migration-new.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tool = join(repoRoot, 'tools/migration-new.mjs');
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });

const ENTITY_OWNED = [
  '-- 0300_sample_things: say here what this table stores (unit X-T01).',
  '',
  "SET LOCAL lock_timeout = '5s';",
  '--> statement-breakpoint',
  'CREATE TABLE "app"."sample_things" (',
  '\t"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,',
  '\t"tenant_id" uuid NOT NULL,',
  '\t"organization_id" uuid NOT NULL,',
  "\t-- add the table's own columns and constraints here",
  '\tCONSTRAINT "sample_things_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),',
  '\tCONSTRAINT "sample_things_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),',
  '\tCONSTRAINT "sample_things_tenant_id_unique" UNIQUE("tenant_id", "id"),',
  '\tCONSTRAINT "sample_things_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id")',
  ');',
  '--> statement-breakpoint',
  "SELECT audit.attach('app.sample_things');",
  '--> statement-breakpoint',
  "SELECT app.enable_tenant_rls('app.sample_things');",
  '',
].join('\n');

test('renders an entity-owned table', () => {
  assert.equal(
    renderMigration({
      table: 'sample_things',
      number: '0300',
      owner: 'x-t01',
      tenantScoped: false,
    }),
    ENTITY_OWNED,
  );
});

test('renders a tenant-scoped table without the entity column', () => {
  const text = renderMigration({
    table: 'sample_things',
    number: '0300',
    owner: 'x-t01',
    tenantScoped: true,
  });
  assert.doesNotMatch(text, /organization_id/);
  assert.doesNotMatch(text, /_tenant_org_fk/);
  assert.doesNotMatch(text, /_tenant_org_id_unique/);
  assert.match(
    text,
    /\tCONSTRAINT "sample_things_tenant_id_unique" UNIQUE\("tenant_id", "id"\)\n\);/,
  );
  assert.match(text, /^SELECT audit\.attach\('app\.sample_things'\);$/m);
  assert.match(text, /^SELECT app\.enable_tenant_rls\('app\.sample_things'\);$/m);
});

test('a dry run prints and writes nothing', () => {
  const result = run('--table', 'sample_things', '--number', '0300', '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(ENTITY_OWNED), result.stdout);
  assert.equal(existsSync(join(repoRoot, 'packages/db/migrations/0300_sample_things.sql')), false);
});

test('exits 2 on a usage error', () => {
  for (const args of [
    ['--number', '0300'],
    ['--table', 'sample_things'],
    ['--table', 'sample_things', '--number', '0300', '--nope'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /^usage: node tools\/migration-new\.mjs/);
  }
});

test('exits 1 on a bad name and on a number outside every block', () => {
  for (const args of [
    ['--table', 'Bad-Name', '--number', '0300'],
    ['--table', 'sample_things', '--number', '0200'],
  ]) {
    const result = run(...args, '--dry-run');
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stderr}`);
  }
});

test('exits 1 when the file exists', () => {
  const result = run('--table', 'tenant_rls_helpers', '--number', '0300', '--dry-run');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /already exists/);
});

test('the final write never replaces a file that appeared after the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-new-'));
  try {
    const path = join(dir, '0300_sample_things.sql');
    writeFileSync(path, 'written by another session\n');
    assert.equal(writeExclusive(path, ENTITY_OWNED), false);
    assert.equal(readFileSync(path, 'utf8'), 'written by another session\n');
    const fresh = join(dir, '0300_other_things.sql');
    assert.equal(writeExclusive(fresh, ENTITY_OWNED), true);
    assert.equal(readFileSync(fresh, 'utf8'), ENTITY_OWNED);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exits 1 on a number in a spare block', () => {
  // 0318 to 0339 belong to "platform-spare": the lead hands those numbers out.
  const result = run('--table', 'sample_things', '--number', '0318', '--dry-run');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /spare block/);
});
