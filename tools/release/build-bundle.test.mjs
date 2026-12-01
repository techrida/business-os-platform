// Runs build-bundle.mjs against a tiny throwaway git repo. Needs `docker compose` (config only, no containers),
// `git`, `tar` and `gzip` on PATH.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const CLI = path.join(import.meta.dirname, 'build-bundle.mjs');
const hex = (c) => c.repeat(64);
const DIGESTS = {
  api: `sha256:${hex('a')}`,
  workspace: `sha256:${hex('b')}`,
  portal: `sha256:${hex('c')}`,
  postgres: `sha256:${hex('d')}`,
  'zitadel-login': `sha256:${hex('e')}`,
  'seed-zitadel': `sha256:${hex('f')}`,
};

const COMPOSE = `name: fixture
x-ca-mount: &ca
  type: bind
  source: \${BOS_RUNTIME_DIR:?set it}/ca.crt
  target: /certs/ca.crt
services:
  postgres:
    image: bos/postgres:16
    build: { context: ../postgres }
    environment:
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?set it}
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ../postgres/pgbackrest.conf:/etc/pgbackrest/pgbackrest.conf:ro
  backup-scheduler:
    image: bos/postgres:16
    volumes:
      - ../backup:/opt/backup:ro
  api:
    image: bos/api:\${BOS_IMAGE_TAG:-dev}
    environment:
      LOG_LEVEL: \${LOG_LEVEL:-info}
    volumes: [*ca]
    env_file:
      - path: \${BOS_RUNTIME_DIR:-../../.dev}/zitadel.env
        required: false
  workspace: { image: 'bos/workspace:\${BOS_IMAGE_TAG:-dev}' }
  portal: { image: 'bos/portal:\${BOS_IMAGE_TAG:-dev}' }
  zitadel-login:
    image: bos/zitadel-login:\${BOS_IMAGE_TAG:-dev}
    build: { context: ../.., dockerfile: infra/login/Dockerfile }
  caddy:
    image: caddy:2
    volumes: [../caddy/Caddyfile:/etc/caddy/Caddyfile:ro, ./local.conf:/etc/local.conf:ro]
  k6:
    image: grafana/k6
    profiles: [tools]
    volumes: [../../perf:/perf:ro]
    environment: { K: '\${K6_ONLY}' }
volumes:
  pgdata: {}
`;
const COMPOSE_PROD = `services:
  api: { pull_policy: never }
  workspace: { pull_policy: never }
  portal: { pull_policy: never }
  zitadel-login: { pull_policy: never }
`;
const COMPOSE_EDGE = `services:
  caddy:
    environment: { EDGE_HOST: '\${ENTRY_HOST}' }
`;
const ENV_EXAMPLE = `# Superuser password.
POSTGRES_PASSWORD=
# Log level.
LOG_LEVEL=info
# Runtime dir.
# BOS_RUNTIME_DIR=/srv/bos
# BOS_IMAGE_TAG=dev
`;
const MAKE_PROD_ENV = `set_key ENTRY_HOST "$entry_host"
set_key BOS_RUNTIME_DIR "$(literal "$runtime_dir")"
secret_keys=(
  POSTGRES_PASSWORD RESTIC_PASSWORD
)
`;

let root;
let repo;
let digestsPath;

function write(rel, text) {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}
const git = (...a) =>
  execFileSync(
    'git',
    [
      '-C',
      repo,
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...a,
    ],
    {
      encoding: 'utf8',
    },
  );
function run(...args) {
  const r = spawnSync(process.execPath, [CLI, '--repo-root', repo, ...args], { encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const outDir = (name) => path.join(root, name);

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-release-test-'));
  repo = path.join(root, 'repo');
  write('infra/compose/compose.yaml', COMPOSE);
  write('infra/compose/compose.prod.yaml', COMPOSE_PROD);
  write('infra/compose/compose.edge.yaml', COMPOSE_EDGE);
  write('infra/compose/compose.dev.yaml', 'services:\n  mailpit: { image: axllent/mailpit }\n');
  write('infra/postgres/Dockerfile', 'FROM postgres:16\n');
  write('infra/postgres/pgbackrest.conf', '[global]\n');
  write('infra/postgres/init-dbs.sh', '#!/bin/sh\n');
  write('infra/backup/backup.sh', '#!/bin/sh\necho backup\n');
  fs.chmodSync(path.join(repo, 'infra/backup/backup.sh'), 0o755);
  write('infra/caddy/Caddyfile', ':80\n');
  write('infra/compose/local.conf', 'x=1\n');
  write('.env.example', ENV_EXAMPLE);
  write('infra/scripts/make-prod-env.sh', MAKE_PROD_ENV);
  write('packages/db/migrations/0000_a.sql', 'select 1;\n');
  write('perf/k6/x.js', '');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  git('tag', 'v0.1.0');
  digestsPath = path.join(root, 'digests.json');
  fs.writeFileSync(digestsPath, JSON.stringify(DIGESTS));
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

test('first release: writes a deterministic bundle, images.txt and SHA256SUMS', () => {
  const out = outDir('out1');
  const r = run('--tag', 'v0.1.0', '--digests', digestsPath, '--out', out, '--prev-tag', 'none');
  assert.equal(r.code, 0, r.stderr);

  const tarball = path.join(out, 'bos-release-v0.1.0.tar.gz');
  const listing = execFileSync('tar', ['-tzvf', tarball, '--numeric-owner'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  const names = listing.map((l) => l.split(/\s+/).pop());
  assert.ok(
    names.every((n) => n.startsWith('bos-release-v0.1.0/')),
    names.join('\n'),
  );
  assert.deepEqual(names, [...names].sort(), 'entries sorted');
  for (const l of listing) {
    assert.match(l, /^\S+ 0\/0 /, l);
    assert.match(l, / 1970-01-01 /, l);
  }
  const files = names
    .map((n) => n.replace(/\/$/, '').slice('bos-release-v0.1.0/'.length))
    .filter(Boolean);
  for (const f of [
    'compose/compose.yaml',
    'compose/compose.prod.yaml',
    'compose/compose.edge.yaml',
    'compose/compose.release.yaml',
    'postgres/pgbackrest.conf',
    'backup/backup.sh',
    'caddy/Caddyfile',
    'compose/local.conf',
    'env.example',
    'RELEASE.md',
  ]) {
    assert.ok(files.includes(f), `bundle has ${f}`);
  }
  for (const f of ['compose/compose.dev.yaml', 'postgres/init-dbs.sh', 'postgres/Dockerfile'])
    assert.ok(!files.includes(f), `bundle lacks ${f}`);

  const images = fs.readFileSync(path.join(out, 'images.txt'), 'utf8').trim().split('\n');
  assert.equal(images.length, 6);
  assert.deepEqual(images, [...images].sort());
  assert.ok(images.includes(`ghcr.io/techrida/bos-api@${DIGESTS.api}`));

  const sums = execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: out, encoding: 'utf8' });
  assert.match(sums, /bos-release-v0\.1\.0\.tar\.gz: OK/);
  assert.match(sums, /images\.txt: OK/);

  const stage = path.join(out, 'bos-release-v0.1.0');
  const overlay = fs.readFileSync(path.join(stage, 'compose/compose.release.yaml'), 'utf8');
  for (const svc of ['postgres', 'backup-scheduler', 'api', 'workspace', 'portal', 'zitadel-login'])
    assert.match(overlay, new RegExp(`^  ${svc}:$`, 'm'));
  assert.doesNotMatch(overlay, /caddy|k6/);

  const env = fs.readFileSync(path.join(stage, 'env.example'), 'utf8');
  for (const line of env.split('\n'))
    if (line && !line.startsWith('#')) assert.match(line, /^[A-Z_][A-Z0-9_]*=$/);
  assert.match(env, /^ENTRY_HOST=$/m);
  assert.doesNotMatch(env, /K6_ONLY/);

  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  assert.match(notes, /^# Business OS v0\.1\.0$/m);
  assert.match(notes, /First release: all migrations\.\n\n- `0000_a\.sql`/);
  assert.match(notes, /First release: see env\.example/);
  assert.match(notes, /set each `ghcr\.io\/techrida\/bos-\*` package public/);
  assert.match(notes, /Migrations only go forward/);
  assert.doesNotMatch(notes, /\{\{/);
});

test('two builds of the same commit are byte-identical, whatever the umask', () => {
  const a = run('--tag', 'v0.1.0', '--digests', digestsPath, '--out', outDir('det-a'));
  assert.equal(a.code, 0, a.stderr);
  const b = spawnSync(
    'sh',
    [
      '-c',
      'umask 077; exec "$0" "$@"',
      process.execPath,
      CLI,
      '--repo-root',
      repo,
      '--tag',
      'v0.1.0',
      '--digests',
      digestsPath,
      '--out',
      outDir('det-b'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(b.status, 0, b.stderr);
  assert.equal(
    fs.readFileSync(path.join(outDir('det-a'), 'SHA256SUMS'), 'utf8'),
    fs.readFileSync(path.join(outDir('det-b'), 'SHA256SUMS'), 'utf8'),
  );
});

test('second release lists only new migrations and env key changes since --prev-tag', () => {
  write('packages/db/migrations/0001_b.sql', 'select 2;\n');
  write('.env.example', `${ENV_EXAMPLE}# A new key.\nNEW_KEY=\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'second');
  try {
    const out = outDir('out2');
    const r = run(
      '--tag',
      'v0.2.0',
      '--digests',
      digestsPath,
      '--out',
      out,
      '--prev-tag',
      'v0.1.0',
    );
    assert.equal(r.code, 0, r.stderr);
    const notes = fs.readFileSync(path.join(out, 'bos-release-v0.2.0', 'RELEASE.md'), 'utf8');
    assert.match(notes, /Previous release: v0\.1\.0/);
    assert.match(notes, /- `0001_b\.sql`/);
    assert.doesNotMatch(notes, /0000_a\.sql/);
    assert.match(notes, /Added:\n\n- `NEW_KEY`/);
  } finally {
    git('reset', '-q', '--hard', 'v0.1.0');
  }
});

test('validation failure: every violation printed, staging kept, no tar.gz or SHA256SUMS', () => {
  write(
    'infra/compose/compose.prod.yaml',
    `${COMPOSE_PROD}  bootstrap-prod:
    image: node:24
    volumes: [../..:/repo:ro]
    environment: { X: '\${NOT_DOCUMENTED}' }
  reports:
    image: acme/reports
    build: { context: ../reports }
`,
  );
  const bad = path.join(root, 'bad-digests.json');
  fs.writeFileSync(bad, JSON.stringify({ ...DIGESTS, api: 'sha256:short' }));
  try {
    const out = outDir('out-bad');
    const r = run('--tag', 'v0.3.0', '--digests', bad, '--out', out, '--prev-tag', 'v9.9.9');
    assert.equal(r.code, 1);
    for (const re of [
      /digests: "api" is not sha256/,
      /service bootstrap-prod: mount "\.\.\/\.\." resolves outside infra\/ \(repo root\)/,
      /env key NOT_DOCUMENTED is interpolated by service bootstrap-prod/,
      /service reports: has build: but image "acme\/reports" has no image mapping/,
      /--prev-tag v9\.9\.9: no such tag/,
    ]) {
      assert.match(r.stderr, re);
    }
    assert.ok(fs.existsSync(path.join(out, 'bos-release-v0.3.0', 'env.example')));
    assert.ok(!fs.existsSync(path.join(out, 'bos-release-v0.3.0.tar.gz')));
    assert.ok(!fs.existsSync(path.join(out, 'SHA256SUMS')));
  } finally {
    write('infra/compose/compose.prod.yaml', COMPOSE_PROD);
  }
});

test('dev content in a copied directory fails the build', () => {
  write('infra/backup/backup.test.mjs', '');
  try {
    const r = run('--tag', 'v0.1.0', '--digests', digestsPath, '--out', outDir('out-dev'));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /dev content in bundle: backup\/backup\.test\.mjs \(test file\)/);
  } finally {
    fs.rmSync(path.join(repo, 'infra/backup/backup.test.mjs'));
  }
});

test('usage errors exit 2', () => {
  assert.equal(run('--tag', '1.2.3', '--digests', digestsPath, '--out', outDir('u1')).code, 2);
  assert.equal(run('--tag', 'v1.2.3-rc1', '--digests', digestsPath, '--out', outDir('u1')).code, 2);
  assert.equal(run('--tag', 'v1.2.3', '--digests', digestsPath).code, 2);
  assert.equal(
    run('--tag', 'v1.2.3', '--digests', digestsPath, '--out', outDir('u1'), '--bypass').code,
    2,
  );
});
