// Policy test (X-T03): the role bos_system is made by script only, and gets exactly the SELECT grants of
// SYSTEM_ROLE_SELECT_TABLES (packages/db/src/system-role.ts).
// Run: node --test tools/policy/system-role.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const SCRIPTS = ['infra/postgres/init-dbs.sh', 'infra/postgres/provision-system-role.sh'];

test('the provisioning script grants exactly the list', () => {
  const granted = [
    ...read('infra/postgres/provision-system-role.sh').matchAll(
      /GRANT SELECT ON (\S+) TO bos_system;/g,
    ),
  ].map((m) => m[1]);
  const literal = /SYSTEM_ROLE_SELECT_TABLES: readonly string\[\] = \[([^\]]*)\]/.exec(
    read('packages/db/src/system-role.ts'),
  );
  assert.ok(literal, 'SYSTEM_ROLE_SELECT_TABLES array literal not found');
  const listed = [...literal[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(granted, listed);
});

test('both scripts create the role with BYPASSRLS and nothing more', () => {
  for (const path of SCRIPTS) {
    const text = read(path);
    assert.match(text, /LOGIN BYPASSRLS/, `${path} must create bos_system with LOGIN BYPASSRLS`);
    assert.doesNotMatch(text.replaceAll('NOSUPERUSER', ''), /SUPERUSER/, `${path} names SUPERUSER`);
    assert.doesNotMatch(text, /GRANT ALL/i, `${path} has GRANT ALL`);
    assert.doesNotMatch(
      text,
      /GRANT[^;]*\b(INSERT|UPDATE|DELETE)\b[^;]*TO bos_system/i,
      `${path} grants a write to bos_system`,
    );
  }
});

test('no migration names bos_system', () => {
  const dir = new URL('../../packages/db/migrations/', import.meta.url);
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .filter((name) => readFileSync(new URL(name, dir), 'utf8').includes('bos_system'));
  assert.deepEqual(
    offenders,
    [],
    'bos_system is made by script only (BYPASSRLS needs the superuser)',
  );
});

test('Q4 the provisioning script grants exactly the listed columns', () => {
  const script = read('infra/postgres/provision-system-role.sh');
  const list = (cols) => cols.split(',').map((c) => c.trim().replaceAll("'", ''));
  const granted = [...script.matchAll(/GRANT SELECT \(([^)]+)\) ON (\S+) TO bos_system;/g)].map(
    (m) => [m[2], list(m[1])],
  );
  const listed = [
    ...read('packages/db/src/system-role.ts').matchAll(/'([a-z_]+\.[a-z0-9_]+)':\s*\[([^\]]*)\]/g),
  ].map((m) => [m[1], list(m[2])]);
  assert.ok(listed.length > 0, 'SYSTEM_ROLE_SELECT_COLUMNS entries not found');
  assert.deepEqual(granted, listed);
  assert.doesNotMatch(script, /GRANT SELECT ON app\.document_versions/);
});

test('the test-only role bos_app_bypass is created only by the test database setup (X-T06)', () => {
  // It skips row-level security. Only the test setup in packages/db/src/testing creates it; besides that, only test
  // files may name it (to give it the test actor): never a migration, the provisioning scripts, a compose file, an env
  // template or any runtime source.
  const grep = (...args) =>
    execFileSync('git', ['grep', '-l', ...args], {
      cwd: new URL('../../', import.meta.url),
      encoding: 'utf8',
    })
      .split('\n')
      .filter((path) => path !== '');
  const setup = new Set([
    'packages/db/src/testing/test-database.ts',
    'packages/db/src/testing/vitest-global-setup.ts',
  ]);
  const isTest = (path) => /\.test\.(ts|mjs)$/.test(path);
  assert.deepEqual(
    grep('bos_app_bypass').filter(
      (path) => !setup.has(path) && !isTest(path) && !path.endsWith('.md'),
    ),
    [],
    'only the test setup and test files name bos_app_bypass',
  );
  assert.deepEqual(
    grep('-i', 'CREATE ROLE bos_app_bypass').filter(
      (path) => !setup.has(path) && path !== 'tools/policy/system-role.test.mjs',
    ),
    [],
    'only the test setup creates bos_app_bypass',
  );
});
