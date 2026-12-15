// Run: node --test tools/release/destructive-line.test.mjs
import assert from 'node:assert/strict';
import { destructiveUnits } from './lib.mjs';
import { test } from 'node:test';

test("destructive units come from the fragments' first lines, in order", () => {
  const fragments =
    '### F03\n\ndestructive migration: yes\n\nTake a backup.\n\n### X-T03\n\ndestructive migration: no\n\nRun it.\n\n### S22\n\ndestructive migration: yes\n\nStop.';
  assert.deepEqual(destructiveUnits(fragments), ['F03', 'S22']);
  assert.deepEqual(destructiveUnits(''), []);
  assert.deepEqual(destructiveUnits('destructive migration: yes\n\n### F03'), []);
});
