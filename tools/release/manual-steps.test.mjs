// Run: node --test tools/release/manual-steps.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { joinManualStepFragments } from './lib.mjs';

function withFolder(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-manual-steps-'));
  try {
    for (const [name, text] of files) fs.writeFileSync(path.join(dir, name), text);
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('fragments are joined in file-name order, each under its unit id in upper case', () => {
  withFolder(
    [
      ['x-t03.md', 'destructive migration: no\n\nCreate the role.\n'],
      ['f03.md', 'destructive migration: yes\n\nTake a backup first.\n'],
    ],
    (dir) => {
      assert.equal(
        joinManualStepFragments(dir),
        '### F03\n\ndestructive migration: yes\n\nTake a backup first.\n\n### X-T03\n\ndestructive migration: no\n\nCreate the role.',
      );
    },
  );
});

test('a fragment whose first line is not the destructive-migration line is refused by name', () => {
  for (const text of [
    'Destructive migration: no\n\nCreate the role.\n',
    'destructive migration: maybe\n\nCreate the role.\n',
    '### Steps\n\nCreate the role.\n',
    '',
  ]) {
    withFolder([['bad.md', text]], (dir) => {
      assert.throws(
        () => joinManualStepFragments(dir),
        /^Error: bad\.md: the first line must be "destructive migration: yes" or "destructive migration: no"$/,
        JSON.stringify(text),
      );
    });
  }
});

test('a missing or empty folder joins to an empty string and other file types are ignored', () => {
  withFolder([], (dir) => {
    assert.equal(joinManualStepFragments(path.join(dir, 'does-not-exist')), '');
    assert.equal(joinManualStepFragments(dir), '');
  });
  withFolder([['notes.txt', 'destructive migration: no\n\nNot a fragment.\n']], (dir) => {
    assert.equal(joinManualStepFragments(dir), '');
  });
});

test("the repository's own fragments are well formed", () => {
  const dir = path.join(import.meta.dirname, 'manual-steps', 'p7');
  assert.ok(joinManualStepFragments(dir).includes('### X-P07\n\ndestructive migration: no'));
  for (const name of fs.readdirSync(dir)) {
    assert.match(name, /^(x-)?[a-z][0-9]{2}\.md$/);
    for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/)) {
      assert.doesNotMatch(line, /^#{1,3} /, `${name}: headings inside a fragment start at ####`);
    }
  }
});
