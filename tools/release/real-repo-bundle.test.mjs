// Builds the release bundle from this repository, the way release.yml's verify job preflights it, with stand-in
// digests. The fixture-based tests (build-bundle.test.mjs, deploy-docs.test.mjs) never see the real compose files
// and env templates, so a compose or env change could break the release while CI stayed green. Needs
// `docker compose` (config only), `git`, `tar` and `gzip` on PATH.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const CLI = path.join(import.meta.dirname, 'build-bundle.mjs');
const REPO = path.join(import.meta.dirname, '..', '..');
const DIGESTS = Object.fromEntries(
  ['api', 'workspace', 'portal', 'docs', 'postgres', 'zitadel-login', 'seed-zitadel', 'caddy'].map(
    (n, i) => [n, `sha256:${'abcdef12'[i].repeat(64)}`],
  ),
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

// v0.5.1 is the first tag with a manual-steps file (tools/release/manual-steps/v0.5.1.md), so its guide shows how the
// generic template text and the release's own steps read together.
const guide = (() => {
  let notes;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-real-guide-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return () => {
    if (notes !== undefined) return notes;
    const digests = path.join(dir, 'digests.json');
    fs.writeFileSync(digests, JSON.stringify(DIGESTS));
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        '--tag',
        'v0.5.1',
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
    notes = fs.readFileSync(path.join(dir, 'out', 'bos-release-v0.5.1', 'RELEASE.md'), 'utf8');
    return notes;
  };
})();

function section(notes, title) {
  const start = notes.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `RELEASE.md has a "## ${title}" section`);
  const end = notes.indexOf('\n## ', start + 1);
  return notes.slice(start, end < 0 ? undefined : end);
}

test('the v0.5.1 guide does not order the notification-text procedure that its manual steps say it does not need', () => {
  const notes = guide();
  const manual = section(notes, 'Manual steps');
  assert.match(manual, /needs no new texts/);
  const step = section(notes, 'Upgrade').match(
    /^6\. If this release changes the ZITADEL image.*$/m,
  )?.[0];
  assert.ok(step, 'upgrade step 6 covers a ZITADEL image change');
  // The generic step defers to the release's manual steps instead of ordering the procedure on every image change.
  assert.match(step, /"Manual steps"/);
  // Silent manual steps still mean run it: a new language without texts logs its codes.
  assert.match(
    step,
    /Run the notification-text procedure in "Known gaps" once if it says so, or if it does not say\./,
  );
  assert.doesNotMatch(step, /\. Run the notification-text procedure in "Known gaps" once\.$/);
  // The one-time correction for an install that never got the texts stays.
  assert.match(step, /finalized before bootstrap-prod set the texts[^.]*once/);
  assert.match(
    section(notes, 'Known gaps'),
    /an install finalized before that change still logs the codes/,
  );
});

test('the known gaps name the release being installed, not an older one', () => {
  const gaps = section(guide(), 'Known gaps');
  assert.match(gaps, /^v0\.5\.1 supports recovery on the same host only\./m);
  assert.doesNotMatch(gaps, /v0\.5\.0/);
});

test("the guide shows the P7 fragments after the tag's own manual steps", () => {
  const manual = section(guide(), 'Manual steps');
  assert.match(manual, /needs no new texts/);
  assert.match(manual, /\n### X-P07\n\ndestructive migration: no\n/);
  assert.ok(manual.indexOf('needs no new texts') < manual.indexOf('### X-P07'));
});
