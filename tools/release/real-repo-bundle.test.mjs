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
    const stage = path.join(dir, 'out', 'bos-release-v0.5.0');
    // Both edge setups ship: bos-dc.sh picks compose.edge.yaml or compose.standalone.yaml by BOS_EDGE_MODE.
    for (const f of ['compose.edge.yaml', 'compose.standalone.yaml']) {
      assert.ok(fs.existsSync(path.join(stage, 'compose', f)), `the bundle has compose/${f}`);
    }
    // The standalone keys are listed, and optional: an edge or proxy install never sets them.
    const lines = fs.readFileSync(path.join(stage, 'env.example'), 'utf8').split('\n');
    for (const key of ['BOS_EDGE_MODE', 'CADDY_ACME_EMAIL', 'STANDALONE_TRUSTED_PROXIES']) {
      const at = lines.indexOf(`${key}=`);
      assert.ok(at > 0, `env.example lists ${key}`);
      assert.equal(lines[at - 1], '# optional', `${key} is optional`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
