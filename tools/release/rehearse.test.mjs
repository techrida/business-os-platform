// Run: node --test tools/release/rehearse.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const releaseDir = path.dirname(fileURLToPath(import.meta.url));
const scriptNames = ['rehearse-upgrade.sh', 'rehearse-rollback.sh'];

function readScript(name) {
  return readFileSync(path.join(releaseDir, name), 'utf8');
}

test('both scripts are strict bash and never trace', () => {
  for (const name of scriptNames) {
    const script = readScript(name);
    assert.ok(script.startsWith('#!/usr/bin/env bash'), `${name} starts with bash`);
    assert.match(script, /(^|\n)set -euo pipefail(?:\n|$)/, `${name} enables strict mode`);
    assert.doesNotMatch(script, /(^|\n)\s*set -x(?:\s|$)/, `${name} never traces`);
  }
});
