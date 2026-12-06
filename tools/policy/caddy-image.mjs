// Shared by edge-modes.test.mjs and prod-compose.test.mjs. Not a test file (no .test. in the name).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Builds the compose Caddy image from infra/caddy when it is not present locally (stock Caddy has no rate_limit). */
export function ensureCaddyImage(image) {
  if (spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8' }).status === 0) return;
  const r = spawnSync(
    'docker',
    ['build', '-t', image, fileURLToPath(new URL('../../infra/caddy/', import.meta.url))],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900_000 },
  );
  assert.equal(r.status, 0, `docker build of ${image} failed:\n${r.stderr}`);
}
