// Run: node --test tools/release/rehearse.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

test('both scripts use only the dev compose files', () => {
  const lib = readScript('rehearse-lib.sh');
  assert.match(
    lib,
    /-f infra\/compose\/compose\.yaml -f infra\/compose\/compose\.dev\.yaml/,
    'rehearse-lib.sh uses the dev compose overlay',
  );
  assert.doesNotMatch(lib, /compose\.prod\.yaml/, 'rehearse-lib.sh never uses production compose');
  assert.doesNotMatch(lib, /(^|\n)\s*set -x(?:\s|$)/, 'rehearse-lib.sh never traces');
  for (const name of scriptNames) {
    const script = readScript(name);
    assert.match(script, /source .*rehearse-lib\.sh/, `${name} sources rehearse-lib.sh`);
    assert.doesNotMatch(script, /compose\.prod\.yaml/, `${name} never uses production compose`);
  }
});

test('the upgrade rehearsal refuses a stack that can send', () => {
  const script = readScript('rehearse-upgrade.sh');
  assert.match(script, /SMTP_URL=smtp:\/\/mailpit:1025/);
  assert.match(script, /webhook_subscriptions/);
  assert.match(script, /integration_connections/);
  assert.match(script, /STEP=sink/);
});

test('writers stay stopped from the checkpoint until the checks pass', () => {
  const script = readScript('rehearse-upgrade.sh');
  const orderedMarkers = [
    'STEP=checkpoint',
    'compose "${PROFILES[@]}" stop api worker workspace portal zitadel-login zitadel-api backup-scheduler caddy',
    'STEP=system-role',
    'STEP=migrate',
    'STEP=checks',
    'STEP=reopen',
    'up -d --wait',
  ];
  let previous = -1;

  for (const marker of orderedMarkers) {
    const position = script.indexOf(marker, previous + 1);
    assert.ok(position > previous, `${marker} follows the previous checkpoint step`);
    previous = position;
  }
});

test('the upgrade rehearsal reuses the upgrade drill', () => {
  const script = readScript('rehearse-upgrade.sh');
  assert.ok(script.includes('bash infra/backup/upgrade-drill.sh --wave 5'));
});

test('the rollback result carries checkpoint, baseline restored and recovery seconds', () => {
  const rollback = readScript('rehearse-rollback.sh');
  const upgrade = readScript('rehearse-upgrade.sh');
  assert.match(rollback, /baselineVersionRestored/);
  assert.match(rollback, /recoverySeconds/);
  assert.match(rollback, /checkpoint/);
  assert.match(rollback, /writesLostAfter/);
  assert.match(upgrade, /writersReopenedAt/);
  assert.match(upgrade, /checkpoint\.json/);
});

test('every step name is set in its script', () => {
  const stepNames = {
    'rehearse-upgrade.sh': [
      'preflight',
      'sink',
      'drill',
      'checkpoint',
      'candidate-images',
      'system-role',
      'migrate',
      'checks',
      'reopen',
      'smoke',
    ],
    'rehearse-rollback.sh': [
      'preflight',
      'dumps-readable',
      'stop',
      'restore',
      'baseline-images',
      'start',
      'health',
      'verify',
    ],
  };

  for (const [name, steps] of Object.entries(stepNames)) {
    const script = readScript(name);
    for (const step of steps) assert.ok(script.includes(`STEP=${step}`), `${name} sets ${step}`);
  }
});

test('a usage error exits 2 with one fail line', () => {
  for (const name of scriptNames) {
    for (const args of [[], ['--bogus']]) {
      const result = spawnSync('bash', [path.join(releaseDir, name), ...args], {
        encoding: 'utf8',
      });
      assert.equal(result.status, 2, `${name} ${args.join(' ')} exits 2`);
      assert.equal(result.stdout.trim(), '{"result":"fail","step":"usage"}');
    }
  }
});

test('every compose run has --no-deps', () => {
  for (const name of scriptNames) {
    const script = readScript(name).replace(/\\\r?\n[\t ]*/g, ' ');
    for (const line of script.split(/\r?\n/)) {
      if (/\bcompose\b/.test(line) && /\brun\b/.test(line)) {
        assert.match(line, /--no-deps/, `${name} compose run includes --no-deps`);
      }
    }
  }
});
