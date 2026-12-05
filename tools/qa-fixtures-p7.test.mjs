// Run: node --test tools/qa-fixtures-p7.test.mjs
// The P7 demo data is plain SQL applied twice by the fixture step, so a statement that is not safe to repeat fails
// on every fresh fixture build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the P7 demo data is applied twice, after the as-built demo data and before the screen fixtures', () => {
  const action = read('../.github/actions/qa-fixtures/action.yml');
  const asBuilt = action.indexOf('< .github/qa/demo-data.sql');
  const p7 = action.indexOf('- name: P7 demo fixtures (SQL, applied twice)');
  const screens = action.indexOf(
    '- name: Playwright fixtures (documents made through the product screens)',
  );
  assert.ok(asBuilt > 0, 'the as-built demo data step is missing');
  assert.ok(p7 > asBuilt, 'the P7 step must come after the as-built demo data');
  assert.ok(screens > p7, 'the P7 step must come before the screen fixtures');
  assert.ok(action.includes('for pass in 1 2; do psql < .github/qa/demo-data-p7.sql; done'));
  assert.ok(action.includes('expected one ZZ-QA-P7 cost centre after two passes'));
});

test('the P7 demo data is one transaction with a section per lane and deletes nothing', () => {
  const sql = read('../.github/qa/demo-data-p7.sql');
  const lines = sql.split('\n');
  assert.equal(
    lines.find((line) => !line.startsWith('--')),
    'BEGIN;',
  );
  assert.ok(sql.endsWith('COMMIT;\n'), 'the file must end with COMMIT; and a newline');
  const sections = ['-- platform', '-- people', '-- finance', '-- supply', '-- commercial'];
  const positions = sections.map((section) => {
    const at = lines.flatMap((line, i) => (line === section ? [i] : []));
    assert.equal(at.length, 1, `${section} must appear exactly once as a whole line`);
    return at[0];
  });
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    'the lane sections are out of order',
  );
  const code = lines.filter((line) => !line.trimStart().startsWith('--')).join('\n');
  assert.doesNotMatch(code, /\b(delete|truncate|drop)\b/i);
});
