// Policy test (X-T06, RESOLUTIONS-R3 R-53): the dev and QA bring-up provision bos_system after migrate, once. Its
// table grants need the migrated tables, and the migrate job's probe refuses a role still holding the old grants.
// Run: node --test tools/policy/bring-up-provision.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const PROVISION = /^\s*bash infra\/postgres\/provision-system-role\.sh(\s+>\s*\/dev\/null)?\s*$/;

/** Index of the one provision line of `lines`; fails unless there is exactly one. */
function provisionLine(path, lines) {
  const hits = lines.flatMap((line, i) => (PROVISION.test(line) ? [i] : []));
  assert.equal(hits.length, 1, `${path} must run provision-system-role.sh exactly once`);
  return hits[0];
}

test('Q12 the dev and QA bring-up provision bos_system after migrate', () => {
  const app = read('infra/scripts/app-up.sh').split('\n');
  const appUp = app.findIndex((line) => line.includes('--profile app up'));
  assert.ok(appUp >= 0, 'app-up.sh starts the app profile (its one-shot migrate service)');
  assert.ok(
    provisionLine('infra/scripts/app-up.sh', app) > appUp,
    'app-up.sh provisions after migrate',
  );

  const qa = read('.github/qa/up.sh').split('\n');
  const migrate = qa.findIndex((line) => line.trim() === 'bash infra/scripts/migrate-dev.sh');
  const apiStart = qa.findIndex((line) => line.includes('node apps/api/dist/main.js'));
  assert.ok(migrate >= 0, '.github/qa/up.sh runs migrate-dev.sh');
  const provision = provisionLine('.github/qa/up.sh', qa);
  assert.ok(provision > migrate, '.github/qa/up.sh provisions after migrate');
  assert.ok(provision < apiStart, '.github/qa/up.sh provisions before the API starts');
});
