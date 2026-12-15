// Run: node --test tools/release/destructive-line.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { destructiveUnits, releaseNotesVars, renderTemplate } from './lib.mjs';
import { test } from 'node:test';

test("destructive units come from the fragments' first lines, in order", () => {
  const fragments =
    '### F03\n\ndestructive migration: yes\n\nTake a backup.\n\n### X-T03\n\ndestructive migration: no\n\nRun it.\n\n### S22\n\ndestructive migration: yes\n\nStop.';
  assert.deepEqual(destructiveUnits(fragments), ['F03', 'S22']);
  assert.deepEqual(destructiveUnits(''), []);
  assert.deepEqual(destructiveUnits('destructive migration: yes\n\n### F03'), []);
});

test('the notes say none when no fragment is destructive', () => {
  const vars = releaseNotesVars({
    tag: 'v0.7.0',
    commit: 'abc',
    date: 'd',
    images: [],
    prevTag: 'v0.5.9',
    migrations: [],
    envDiff: { added: [], removed: [] },
    manualSteps: '',
  });
  assert.equal(vars.destructive_migrations, 'none');
  const tmpl = fs.readFileSync(new URL('./RELEASE.md.tmpl', import.meta.url), 'utf8');
  const notes = renderTemplate(tmpl, vars);
  assert.match(notes, /^Destructive migrations: none$/m);
});

test('the notes name the destructive units', () => {
  const vars = releaseNotesVars({
    tag: 'v0.7.0',
    commit: 'abc',
    date: 'd',
    images: [],
    prevTag: 'v0.5.9',
    migrations: [],
    envDiff: { added: [], removed: [] },
    manualSteps: '',
    destructive: ['F03', 'S22'],
  });
  assert.equal(
    vars.destructive_migrations,
    'yes, in F03, S22. Read their manual steps below and take the backup they ask for before you upgrade.',
  );
});
