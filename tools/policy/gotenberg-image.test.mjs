// Policy test (P7 X-C10): the PDF renderer runs the Chromium-only Gotenberg image, stops Chromium after 15 idle
// minutes, is health-checked every 30 s and caps its logs; the worker passes RENDER_CONCURRENCY with default 1.
// Run: node --test tools/policy/gotenberg-image.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const compose = readFileSync(new URL('../../infra/compose/compose.yaml', import.meta.url), 'utf8');

/** The service block of `name`: from its two-space header to the next one. */
function serviceBlock(name) {
  const lines = compose.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.ok(start >= 0, `service ${name}`);
  const end = lines.findIndex((line, i) => i > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

const FLAGS = [
  '--chromium-idle-shutdown-timeout=900s',
  '--chromium-restart-after=100',
  '--chromium-max-queue-size=20',
  '--api-timeout=40s',
  '--api-disable-download-from',
  '--webhook-disable',
];

test('gotenberg runs the Chromium-only image with idle stop, 30 s health checks and capped logs', () => {
  const gotenberg = serviceBlock('gotenberg');
  assert.match(gotenberg, /image: gotenberg\/gotenberg:[^@\s]*-chromium@sha256:[0-9a-f]{64}/);
  for (const flag of FLAGS) {
    assert.ok(gotenberg.includes(`- ${flag}\n`), `gotenberg command has ${flag}`);
  }
  assert.ok(gotenberg.includes('interval: 30s'), 'health check every 30 s');
  assert.ok(gotenberg.includes('max-size: 10m'), 'log files capped at 10 MB');
  assert.ok(gotenberg.includes("max-file: '5'"), 'five log files kept');
  assert.ok(
    serviceBlock('worker').includes('RENDER_CONCURRENCY: ${RENDER_CONCURRENCY:-1}'),
    'worker passes RENDER_CONCURRENCY, default 1',
  );
});
