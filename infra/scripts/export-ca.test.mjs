// Run: node --test infra/scripts/export-ca.test.mjs
// export-ca.sh with a fake docker on PATH that would succeed, so only the argument check can stop it. It runs as a
// copy in a temp repo layout (<tmp>/infra/scripts), so a default path relative to the repo lands in the temp dir.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'export-ca.sh');

function run(args) {
  const dir = mkdtempSync(join(tmpdir(), 'export-ca-out-'));
  try {
    const bin = join(dir, 'bin');
    const log = join(dir, 'docker.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'docker'),
      `#!/usr/bin/env bash\necho "$*" >>'${log}'\nif [[ $1 == ps ]]; then echo cid; exit 0; fi\nprintf CERT > "$3"\n`,
      { mode: 0o755 },
    );
    writeFileSync(join(bin, 'openssl'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const copy = join(dir, 'infra', 'scripts', 'export-ca.sh');
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(script, copy);
    const r = spawnSync('bash', [copy, ...args.map((a) => a.replace('$DIR', dir))], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    return {
      ...r,
      dockerCalled: existsSync(log),
      wrote: existsSync(join(dir, 'ca.crt')),
      wroteDev: existsSync(join(dir, '.dev', 'caddy-root.crt')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('export-ca.sh without --out is a usage error and touches nothing', () => {
  for (const args of [[], ['--project', 'p']]) {
    const r = run(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--out is required/);
    assert.match(r.stderr, /Usage:/);
    assert.equal(r.dockerCalled, false, 'docker ran without --out');
    assert.equal(r.wroteDev, false, 'wrote the certificate under the repo .dev');
  }
});

test('export-ca.sh writes where --out says', () => {
  const r = run(['--project', 'p', '--out', '$DIR/ca.crt']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.wrote, true);
});

test('bundle resolves caddy through its compose wrapper with BOS_ENV_FILE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'export-ca-project-'));
  try {
    copyFileSync(script, join(dir, 'export-ca.sh'));
    writeFileSync(
      join(dir, 'bos-dc.sh'),
      '#!/bin/sh\n[ "$*" = "--profile core ps -q caddy" ] && [ -f "$BOS_ENV_FILE" ] && echo expected\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, 'docker'),
      '#!/bin/sh\n[ "$1" = cp ] && [ "${2%%:*}" = expected ] && echo CERT > "$3"\n',
      { mode: 0o755 },
    );
    writeFileSync(join(dir, 'openssl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(dir, 'env'), 'COMPOSE_PROJECT_NAME=custom\n');
    const r = spawnSync('bash', [join(dir, 'export-ca.sh'), '--out', join(dir, 'ca')], {
      encoding: 'utf8',
      env: { PATH: dir + ':' + process.env.PATH, BOS_ENV_FILE: join(dir, 'env') },
    });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
