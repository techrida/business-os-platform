// Builds the release bundle from this repository, the way release.yml's verify job preflights it, with stand-in
// digests. The fixture-based tests (build-bundle.test.mjs, deploy-docs.test.mjs) never see the real compose files
// and env templates, so a compose or env change could break the release while CI stayed green. Needs
// `docker compose` (config only), `git`, `tar` and `gzip` on PATH.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const CLI = path.join(import.meta.dirname, 'build-bundle.mjs');
const REPO = path.join(import.meta.dirname, '..', '..');
const DIGESTS = Object.fromEntries(
  ['api', 'workspace', 'portal', 'postgres', 'zitadel-login', 'seed-zitadel'].map((n, i) => [
    n,
    `sha256:${'abcdef'[i].repeat(64)}`,
  ]),
);

test('the real repository builds a release bundle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-real-bundle-'));
  try {
    const digests = path.join(dir, 'digests.json');
    fs.writeFileSync(digests, JSON.stringify(DIGESTS));
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        '--tag',
        'v0.5.0',
        '--digests',
        digests,
        '--out',
        path.join(dir, 'out'),
        '--prev-tag',
        'none',
        '--repo-root',
        REPO,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 0, `build-bundle failed:\n${r.stdout}\n${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
