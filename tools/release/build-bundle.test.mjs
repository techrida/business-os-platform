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
  docs: `sha256:${hex('2')}`,
  postgres: `sha256:${hex('d')}`,
  'zitadel-login': `sha256:${hex('e')}`,
  'seed-zitadel': `sha256:${hex('f')}`,
  caddy: `sha256:${hex('1')}`,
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
      - path: \${BOS_RUNTIME_DIR:?set it}/zitadel.env
        required: false
  workspace: { image: 'bos/workspace:\${BOS_IMAGE_TAG:-dev}' }
  portal: { image: 'bos/portal:\${BOS_IMAGE_TAG:-dev}' }
  docs: { image: 'bos/docs:\${BOS_IMAGE_TAG:-dev}' }
  zitadel-login:
    image: bos/zitadel-login:\${BOS_IMAGE_TAG:-dev}
    build: { context: ../.., dockerfile: infra/login/Dockerfile }
  bootstrap:
    image: bos/seed-zitadel:\${BOS_IMAGE_TAG:-dev}
  caddy:
    image: bos/caddy:2.11-rl-test
    build: { context: ../caddy }
    volumes: [../caddy/Caddyfile:/etc/caddy/Caddyfile:ro, ./local.conf:/etc/local.conf:ro]
volumes:
  pgdata: {}
`;
const COMPOSE_PROD = `services:
  api: { pull_policy: never }
  workspace: { pull_policy: never }
  portal: { pull_policy: never }
  docs: { pull_policy: never }
  zitadel-login: { pull_policy: never }
`;
const COMPOSE_EDGE = `services:
  caddy:
    environment: { EDGE_HOST: '\${ENTRY_HOST}' }
`;
// The standalone overlay ships beside the edge one and is checked as its own model (base + prod + standalone).
const COMPOSE_STANDALONE = `services:
  caddy:
    ports: ['0.0.0.0:443:443']
    environment: { ACME: '\${STANDALONE_ONLY_KEY:?set it}' }
`;
const ENV_EXAMPLE = `# Superuser password.
POSTGRES_PASSWORD=
# Log level.
LOG_LEVEL=info
# Runtime dir.
# BOS_RUNTIME_DIR=/srv/bos
# BOS_IMAGE_TAG=dev
# Standalone only.
# STANDALONE_ONLY_KEY=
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
  write('infra/compose/compose.standalone.yaml', COMPOSE_STANDALONE);
  write('infra/compose/compose.dev.yaml', 'services:\n  mailpit: { image: axllent/mailpit }\n');
  write('infra/postgres/Dockerfile', 'FROM postgres:16\n');
  write('infra/postgres/pgbackrest.conf', '[global]\n');
  write('infra/postgres/init-dbs.sh', '#!/bin/sh\n');
  write('infra/postgres/provision-system-role.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(repo, 'infra/postgres/provision-system-role.sh'), 0o755);
  write('infra/backup/backup.sh', '#!/bin/sh\necho backup\n');
  fs.chmodSync(path.join(repo, 'infra/backup/backup.sh'), 0o755);
  write('infra/caddy/Caddyfile', ':80\n');
  write('infra/compose/local.conf', 'x=1\n');
  write('.env.example', ENV_EXAMPLE);
  write('infra/scripts/make-prod-env.sh', MAKE_PROD_ENV);
  fs.chmodSync(path.join(repo, 'infra/scripts/make-prod-env.sh'), 0o755);
  write('infra/scripts/export-ca.sh', '#!/bin/sh\necho ca\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/export-ca.sh'), 0o755);
  write('infra/scripts/bos-dc.sh', '#!/bin/sh\necho dc\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/bos-dc.sh'), 0o755);
  write('infra/scripts/token-expiry.sh', '#!/bin/sh\necho expiry\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/token-expiry.sh'), 0o755);
  write('packages/db/migrations/0000_a.sql', 'select 1;\n');
  write('packages/db/migrations/meta/_journal.json', '{"entries":[]}\n');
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
    'compose/compose.standalone.yaml',
    'compose/compose.release.yaml',
    'postgres/pgbackrest.conf',
    'backup/backup.sh',
    'caddy/Caddyfile',
    'compose/local.conf',
    'env.example',
    'RELEASE.md',
    'scripts/make-prod-env.sh',
    'scripts/export-ca.sh',
    'scripts/bos-dc.sh',
    'scripts/token-expiry.sh',
    'postgres/provision-system-role.sh',
  ]) {
    assert.ok(files.includes(f), `bundle has ${f}`);
  }
  // The server runbook runs these scripts from the unpacked bundle, so they ship executable.
  for (const f of [
    'scripts/make-prod-env.sh',
    'scripts/export-ca.sh',
    'scripts/bos-dc.sh',
    'scripts/token-expiry.sh',
  ]) {
    const line = listing.find((l) => l.endsWith(`bos-release-v0.1.0/${f}`));
    assert.match(line ?? '', /^-rwxr-xr-x /, `${f} is executable in the tarball`);
  }
  for (const f of ['compose/compose.dev.yaml', 'postgres/init-dbs.sh', 'postgres/Dockerfile'])
    assert.ok(!files.includes(f), `bundle lacks ${f}`);

  const images = fs.readFileSync(path.join(out, 'images.txt'), 'utf8').trim().split('\n');
  assert.equal(images.length, 8);
  assert.deepEqual(images, [...images].sort());
  assert.ok(images.includes(`ghcr.io/techrida/bos-api@${DIGESTS.api}`));

  const sums = execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: out, encoding: 'utf8' });
  assert.match(sums, /bos-release-v0\.1\.0\.tar\.gz: OK/);
  assert.match(sums, /images\.txt: OK/);

  const stage = path.join(out, 'bos-release-v0.1.0');
  const overlay = fs.readFileSync(path.join(stage, 'compose/compose.release.yaml'), 'utf8');
  for (const svc of [
    'postgres',
    'backup-scheduler',
    'api',
    'workspace',
    'portal',
    'docs',
    'zitadel-login',
    'bootstrap',
  ])
    assert.match(overlay, new RegExp(`^  ${svc}:$`, 'm'));
  assert.match(
    overlay,
    new RegExp(`^  caddy:\n    image: ghcr\\.io/techrida/bos-caddy@${DIGESTS.caddy}$`, 'm'),
  );

  const env = fs.readFileSync(path.join(stage, 'env.example'), 'utf8');
  for (const line of env.split('\n'))
    if (line && !line.startsWith('#')) assert.match(line, /^[A-Z_][A-Z0-9_]*=$/);
  assert.match(env, /^ENTRY_HOST=$/m);
  // Env keys come from the staged model: the overlay pins every BOS_IMAGE_TAG user, so the key drops out.
  assert.doesNotMatch(env, /BOS_IMAGE_TAG/);

  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  assert.match(notes, /^# Business OS v0\.1\.0$/m);
  assert.match(
    notes,
    /^- Security checklist \(OWASP ASVS Level 2\): (?:filled, no open fail item|not filled)/m,
  );
  assert.match(notes, /asvs-v0\.1\.0\.md/);
  assert.match(notes, /^Destructive migrations: none$/m);
  assert.match(notes, /First release: all migrations\.\n\n- `0000_a\.sql`\n\n/);
  assert.doesNotMatch(notes, /_journal/);
  assert.match(notes, /First release: see env\.example/);
  assert.match(notes, /Docker Compose v2\.24\.4 or later/);
  assert.match(notes, /No release-specific manual steps were recorded for v0\.1\.0\./);
  assert.doesNotMatch(notes, /TODO/);
  assert.match(notes, /set each `ghcr\.io\/techrida\/bos-\*` package public/);
  assert.match(notes, /Migrations only go forward/);
  assert.doesNotMatch(notes, /\{\{/);
});

test('two builds of the same commit are byte-identical, whatever the umask', () => {
  // No shell: a preloaded data: module sets the umask inside the builder's own process (git, tar and gzip
  // inherit it).
  const build = (umask, name) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,process.umask(${umask})`,
        CLI,
        '--repo-root',
        repo,
        '--tag',
        'v0.1.0',
        '--digests',
        digestsPath,
        '--out',
        outDir(name),
      ],
      { encoding: 'utf8' },
    );
  const a = build('0o022', 'det-a');
  assert.equal(a.status, 0, a.stderr);
  const b = build('0o077', 'det-b');
  assert.equal(b.status, 0, b.stderr);
  // Each umask really applied: the staging dir the builder created carries it.
  const stageMode = (name) =>
    fs.statSync(path.join(outDir(name), 'bos-release-v0.1.0')).mode & 0o777;
  assert.equal(stageMode('det-a'), 0o755);
  assert.equal(stageMode('det-b'), 0o700);
  assert.equal(
    fs.readFileSync(path.join(outDir('det-a'), 'SHA256SUMS'), 'utf8'),
    fs.readFileSync(path.join(outDir('det-b'), 'SHA256SUMS'), 'utf8'),
  );
});

test('second release lists only new migrations and env key changes since --prev-tag', () => {
  write('packages/db/migrations/0001_b.sql', 'select 2;\n');
  write('.env.example', `${ENV_EXAMPLE}# A new key.\nNEW_KEY=\n`);
  // Only .sql files count: a journal change is neither listed nor a violation.
  write('packages/db/migrations/meta/_journal.json', '{"entries":[1]}\n');
  write('tools/release/manual-steps/v0.2.0.md', '- Rotate the webhook secret before deploying.\n');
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
    assert.doesNotMatch(notes, /_journal/);
    assert.match(notes, /## Manual steps\n\n- Rotate the webhook secret before deploying\.\n/);
    assert.doesNotMatch(notes, /No release-specific manual steps/);
    assert.match(notes, /set each `ghcr\.io\/techrida\/bos-\*` package public/);
  } finally {
    git('reset', '-q', '--hard', 'v0.1.0');
  }
});

test("per-unit manual-step fragments follow the tag's own steps in the guide", () => {
  write('tools/release/manual-steps/v0.2.0.md', '- Rotate the webhook secret before deploying.\n');
  write(
    'tools/release/manual-steps/p7/x-t03.md',
    'destructive migration: no\n\nCreate the role.\n',
  );
  write(
    'tools/release/manual-steps/p7/f03.md',
    'destructive migration: yes\n\nTake a backup first.\n',
  );
  git('add', '-A');
  git('commit', '-q', '-m', 'fragments');
  try {
    const out = outDir('out-frag');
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
    assert.match(
      notes,
      /## Manual steps\n\n- Rotate the webhook secret before deploying\.\n\n### F03\n\ndestructive migration: yes\n\nTake a backup first\.\n\n### X-T03\n\ndestructive migration: no\n\nCreate the role\.\n/,
    );

    // A tag without its own file still gets the fragments, and not the "nothing recorded" line.
    const outOnly = outDir('out-frag-only');
    const r2 = run(
      '--tag',
      'v0.3.0',
      '--digests',
      digestsPath,
      '--out',
      outOnly,
      '--prev-tag',
      'v0.1.0',
    );
    assert.equal(r2.code, 0, r2.stderr);
    const onlyNotes = fs.readFileSync(
      path.join(outOnly, 'bos-release-v0.3.0', 'RELEASE.md'),
      'utf8',
    );
    assert.match(onlyNotes, /## Manual steps\n\n### F03\n/);
    assert.doesNotMatch(onlyNotes, /No release-specific manual steps/);
  } finally {
    git('reset', '-q', '--hard', 'v0.1.0');
  }
});

test('a fragment without the destructive-migration line fails the build', () => {
  write('tools/release/manual-steps/p7/x-t03.md', '### Steps\n\nCreate the role.\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'bad fragment');
  try {
    const out = outDir('out-frag-bad');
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
    assert.equal(r.code, 1);
    assert.match(
      r.stderr,
      /manual steps: x-t03\.md: the first line must be "destructive migration: yes" or "destructive migration: no"/,
    );
    assert.deepEqual(
      fs.readdirSync(out).filter((name) => name.endsWith('.tar.gz')),
      [],
    );
  } finally {
    git('reset', '-q', '--hard', 'v0.1.0');
  }
});

test('a changed or deleted released migration fails the build', () => {
  write('packages/db/migrations/0000_a.sql', 'select 1; -- edited\n');
  write('packages/db/migrations/0001_b.sql', 'select 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'edit a released migration');
  try {
    const r = run(
      '--tag',
      'v0.2.0',
      '--digests',
      digestsPath,
      '--out',
      outDir('out-mig'),
      '--prev-tag',
      'v0.1.0',
    );
    assert.equal(r.code, 1);
    assert.match(
      r.stderr,
      /migration packages\/db\/migrations\/0000_a\.sql: status M since v0\.1\.0/,
    );
    assert.doesNotMatch(r.stderr, /0001_b\.sql/);
    git('rm', '-q', 'packages/db/migrations/0000_a.sql');
    git('commit', '-q', '-m', 'delete it');
    const d = run(
      '--tag',
      'v0.2.0',
      '--digests',
      digestsPath,
      '--out',
      outDir('out-mig'),
      '--prev-tag',
      'v0.1.0',
    );
    assert.equal(d.code, 1);
    assert.match(
      d.stderr,
      /migration packages\/db\/migrations\/0000_a\.sql: status D since v0\.1\.0/,
    );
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
  legacy:
    image: '\${REG:-bos}/api:1'
    environment: { MAIL_UPSTREAM: 'mailpit:8025', SEED: '\${SEED_DIR:-../../.dev}/x.json' }
    secrets: [db_pw, runtime_pw]
  k6:
    image: grafana/k6@sha256:${hex('7')}
    profiles: [tools]
secrets:
  db_pw: { file: ../secrets/db_pw.txt }
  runtime_pw: { file: '\${BOS_RUNTIME_DIR:?set it}/runtime_pw' }
`,
  );
  write('infra/secrets/db_pw.txt', 'not-a-real-secret\n');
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
      // A git error while listing migrations is a violation, never a silent "none".
      /migrations: git diff failed: /,
      /service k6: dev-only service must not be in the release compose model/,
      /service legacy: environment\.MAIL_UPSTREAM refers to dev-only content/,
      /service legacy: environment\.SEED refers to dev-only content/,
      /staged bundle: service legacy image "\$\{REG:-bos\}\/api:1" is not pinned by @sha256: digest/,
      /staged bundle: service reports image "acme\/reports" is not pinned/,
      /staged bundle: service reports has build:/,
      /service legacy: secret "\.\.\/secrets\/db_pw\.txt" would be copied into the bundle/,
    ]) {
      assert.match(r.stderr, re);
    }
    assert.doesNotMatch(r.stderr, /runtime_pw/);
    assert.ok(!fs.existsSync(path.join(out, 'bos-release-v0.3.0', 'secrets')));
    assert.ok(fs.existsSync(path.join(out, 'bos-release-v0.3.0', 'env.example')));
    assert.ok(!fs.existsSync(path.join(out, 'bos-release-v0.3.0.tar.gz')));
    assert.ok(!fs.existsSync(path.join(out, 'SHA256SUMS')));
  } finally {
    write('infra/compose/compose.prod.yaml', COMPOSE_PROD);
    fs.rmSync(path.join(repo, 'infra/secrets'), { recursive: true, force: true });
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

test('the standalone overlay ships, its keys are optional, and its own model gets the release checks', () => {
  const good = run('--tag', 'v0.1.0', '--digests', digestsPath, '--out', outDir('out-sa'));
  assert.equal(good.code, 0, good.stderr);
  const stage = path.join(outDir('out-sa'), 'bos-release-v0.1.0');
  assert.equal(
    fs.readFileSync(path.join(stage, 'compose', 'compose.standalone.yaml'), 'utf8'),
    COMPOSE_STANDALONE,
  );
  const lines = fs.readFileSync(path.join(stage, 'env.example'), 'utf8').split('\n');
  assert.equal(lines[lines.indexOf('STANDALONE_ONLY_KEY=') - 1], '# optional');

  write(
    'infra/compose/compose.standalone.yaml',
    `${COMPOSE_STANDALONE}  api:
    environment: { SEED: '../../.dev/seed.json' }
  sidecar:
    image: acme/sidecar
    build: { context: ../sidecar }
`,
  );
  try {
    const r = run('--tag', 'v0.1.0', '--digests', digestsPath, '--out', outDir('out-sa-bad'));
    assert.equal(r.code, 1);
    for (const re of [
      /standalone: service api: environment\.SEED refers to dev-only content/,
      /standalone: staged bundle: service sidecar image "acme\/sidecar" is not pinned/,
      /standalone: staged bundle: service sidecar has build:/,
    ]) {
      assert.match(r.stderr, re);
    }
  } finally {
    write('infra/compose/compose.standalone.yaml', COMPOSE_STANDALONE);
  }
});
