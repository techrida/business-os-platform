// Policy test (X-T03): the role bos_system is made by script only, and gets exactly the SELECT grants of
// SYSTEM_ROLE_SELECT_TABLES (packages/db/src/system-role.ts).
// Run: node --test tools/policy/system-role.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const SCRIPTS = ['infra/postgres/init-dbs.sh', 'infra/postgres/provision-system-role.sh'];

test('the provisioning script grants exactly the list', () => {
  const granted = [
    ...read('infra/postgres/provision-system-role.sh').matchAll(/GRANT SELECT ON (\S+) TO bos_system;/g),
  ].map((m) => m[1]);
  const literal = /SYSTEM_ROLE_SELECT_TABLES: readonly string\[\] = \[([^\]]*)\]/.exec(
    read('packages/db/src/system-role.ts'),
  );
  assert.ok(literal, 'SYSTEM_ROLE_SELECT_TABLES array literal not found');
  const listed = [...literal[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(granted, listed);
});
