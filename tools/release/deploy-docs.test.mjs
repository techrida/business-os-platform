// The bundle documents and carries its own deploy: scripts/bos-dc.sh is the one compose invocation, and RELEASE.md
// gives the first-install and upgrade procedures with it. Builds a bundle from a tiny fixture repo, as
// build-bundle.test.mjs does, but ships the real infra/scripts/bos-dc.sh. Needs `docker compose` (config only),
// `git`, `tar` and `gzip` on PATH; bos-dc.sh itself runs against a fake `docker` that records its argv.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const CLI = path.join(import.meta.dirname, 'build-bundle.mjs');
const REAL_BOS_DC = path.join(import.meta.dirname, '..', '..', 'infra', 'scripts', 'bos-dc.sh');
const DIGESTS = Object.fromEntries(
  ['api', 'workspace', 'portal', 'docs', 'postgres', 'zitadel-login', 'seed-zitadel', 'caddy'].map(
    (n, i) => [n, `sha256:${'abcdef12'[i].repeat(64)}`],
  ),
);
const COMPOSE = `name: fixture
services:
  postgres: { image: 'bos/postgres:16' }
  backup-scheduler:
    image: bos/postgres:16
    volumes: [../backup:/opt/backup:ro]
  api: { image: 'bos/api:\${BOS_IMAGE_TAG:-dev}' }
  workspace: { image: 'bos/workspace:\${BOS_IMAGE_TAG:-dev}' }
  portal: { image: 'bos/portal:\${BOS_IMAGE_TAG:-dev}' }
  docs: { image: 'bos/docs:\${BOS_IMAGE_TAG:-dev}' }
  zitadel-login: { image: 'bos/zitadel-login:\${BOS_IMAGE_TAG:-dev}' }
  bootstrap-prod: { image: 'bos/seed-zitadel:\${BOS_IMAGE_TAG:-dev}' }
  caddy: { image: 'bos/caddy:2.11-rl-test' }
`;

let root;
let repo;
let stage;
let fakeBin;
let callDir;

function write(rel, text) {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-deploy-docs-'));
  repo = path.join(root, 'repo');
  write('infra/compose/compose.yaml', COMPOSE);
  write('infra/compose/compose.prod.yaml', 'services:\n  api: { pull_policy: never }\n');
  write('infra/compose/compose.edge.yaml', 'services:\n  postgres: { restart: always }\n');
  write('infra/backup/backup.sh', '#!/bin/sh\n');
  write('.env.example', '# Runtime dir.\n# BOS_RUNTIME_DIR=/srv/bos\n');
  write('infra/scripts/make-prod-env.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/make-prod-env.sh'), 0o755);
  write('infra/scripts/export-ca.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/export-ca.sh'), 0o755);
  write('infra/postgres/provision-system-role.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(repo, 'infra/postgres/provision-system-role.sh'), 0o755);
  write('infra/scripts/token-expiry.sh', '#!/bin/sh\necho expiry\n');
  fs.chmodSync(path.join(repo, 'infra/scripts/token-expiry.sh'), 0o755);
  // The real file with its real mode: the bundle must not depend on a chmod done here.
  if (fs.existsSync(REAL_BOS_DC)) {
    fs.copyFileSync(REAL_BOS_DC, path.join(repo, 'infra/scripts/bos-dc.sh'));
    fs.chmodSync(path.join(repo, 'infra/scripts/bos-dc.sh'), fs.statSync(REAL_BOS_DC).mode);
  }
  write('packages/db/migrations/0000_a.sql', 'select 1;\n');
  const git = (...a) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=f', '-c', 'user.email=f@example.invalid', ...a],
      { encoding: 'utf8' },
    );
  git('init', '-q', '-b', 'main');
  git('-c', 'core.hooksPath=/dev/null', 'add', '-A');
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'f');

  const digestsPath = path.join(root, 'digests.json');
  fs.writeFileSync(digestsPath, JSON.stringify(DIGESTS));
  const out = path.join(root, 'out');
  const r = spawnSync(
    process.execPath,
    [CLI, '--repo-root', repo, '--tag', 'v1.2.3', '--digests', digestsPath, '--out', out],
    { encoding: 'utf8' },
  );
  stage = path.join(out, 'bos-release-v1.2.3');
  // Every test below reads the staged bundle: a failed build must stop them, not leave a half-written stage.
  assert.equal(r.status, 0, `build-bundle failed:\n${r.stderr}`);

  fakeBin = path.join(root, 'bin');
  callDir = path.join(root, 'calls');
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(
    path.join(fakeBin, 'docker'),
    // bos-dc.sh asks for the Compose version first; that query is answered and not recorded.
    '#!/usr/bin/env bash\nif [ "$*" = "compose version --short" ]; then echo 2.24.4; exit 0; fi\nn=$(ls "$FAKE_DOCKER_CALLS" | wc -l)\nprintf "%s\\0" "$@" > "$FAKE_DOCKER_CALLS/$n"\n',
  );
  fs.chmodSync(path.join(fakeBin, 'docker'), 0o755);
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

function envFile(name, mode) {
  const p = path.join(root, name);
  fs.writeFileSync(p, 'ENTRY_HOST=bos.example.invalid\n');
  fs.chmodSync(p, mode);
  return p;
}

// Runs the staged bos-dc.sh from an unrelated working directory. Returns the result and every recorded docker argv.
function runBosDc(env, ...args) {
  fs.rmSync(callDir, { recursive: true, force: true });
  fs.mkdirSync(callDir);
  const r = spawnSync(path.join(stage, 'scripts', 'bos-dc.sh'), args, {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: {
      PATH: `${fakeBin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? root,
      FAKE_DOCKER_CALLS: callDir,
      ...env,
    },
  });
  const calls = fs
    .readdirSync(callDir)
    .sort((a, b) => Number(a) - Number(b))
    .map((f) => fs.readFileSync(path.join(callDir, f), 'utf8').split('\0').slice(0, -1));
  return { ...r, calls };
}

test('the bundle ships scripts/bos-dc.sh, executable', () => {
  const p = path.join(stage, 'scripts', 'bos-dc.sh');
  assert.ok(fs.existsSync(p), 'scripts/bos-dc.sh is in the bundle');
  assert.equal(fs.statSync(p).mode & 0o111, 0o111, 'scripts/bos-dc.sh is executable');
});

test('RELEASE.md leads with the DC line and gives the first-install and upgrade procedures', () => {
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  assert.match(notes, /^DC="scripts\/bos-dc\.sh"$/m);
  assert.match(notes, /^export BOS_ENV_FILE=/m);
  assert.match(
    notes,
    /docker compose --env-file "\$BOS_ENV_FILE" -f "\$PWD\/compose\/compose\.yaml" -f "\$PWD\/compose\/compose\.prod\.yaml" -f "\$PWD\/compose\/compose\.edge\.yaml" -f "\$PWD\/compose\/compose\.release\.yaml"/,
  );
  assert.match(notes, /^## First install$/m);
  assert.match(notes, /^## Upgrade$/m);
  // The DC line comes before both procedures.
  const dc = notes.indexOf('DC="scripts/bos-dc.sh"');
  assert.ok(dc < notes.indexOf('## First install') && dc < notes.indexOf('## Upgrade'));
  assert.match(notes, /\$DC --profile core --profile app run --rm migrate/);
  assert.match(notes, /--finalize --api-recreated/);
  assert.match(notes, /--runtime-dir \/var\/lib\/bos\/runtime/);
  assert.doesNotMatch(notes, /compose\.dev\.yaml|infra\/compose/);
});

test('bos-dc.sh passes the external env file and all four compose files as absolute paths', () => {
  const env = envFile('prod.env', 0o600);
  const r = runBosDc({ BOS_ENV_FILE: env }, '--profile', 'core', 'ps');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 1);
  const compose = (f) => path.join(fs.realpathSync(stage), 'compose', f);
  assert.deepEqual(r.calls[0], [
    'compose',
    '--env-file',
    env,
    '-f',
    compose('compose.yaml'),
    '-f',
    compose('compose.prod.yaml'),
    '-f',
    compose('compose.edge.yaml'),
    '-f',
    compose('compose.release.yaml'),
    '--profile',
    'core',
    'ps',
  ]);
});

test('bos-dc.sh refuses an unset, missing or group/other-readable env file', () => {
  for (const [env, re] of [
    [{}, /BOS_ENV_FILE is not set/],
    [{ BOS_ENV_FILE: path.join(root, 'nope.env') }, /not a file/],
    [{ BOS_ENV_FILE: envFile('loose.env', 0o644) }, /mode 644/],
    [{ BOS_ENV_FILE: envFile('group.env', 0o640) }, /mode 640/],
  ]) {
    const r = runBosDc(env, 'ps');
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.match(r.stderr, re);
    assert.equal(r.calls.length, 0, 'docker never runs');
  }
});

test('bos-dc.sh refuses to run from a repository checkout', () => {
  const p = path.join(repo, 'infra', 'scripts', 'bos-dc.sh');
  assert.ok(fs.existsSync(p), 'infra/scripts/bos-dc.sh exists');
  fs.rmSync(callDir, { recursive: true, force: true });
  fs.mkdirSync(callDir);
  const r = spawnSync(p, ['ps'], {
    encoding: 'utf8',
    env: {
      PATH: `${fakeBin}:${process.env.PATH}`,
      FAKE_DOCKER_CALLS: callDir,
      BOS_ENV_FILE: envFile('repo.env', 0o600),
    },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unpacked release bundle/);
  assert.equal(fs.readdirSync(callDir).length, 0);
});

// RELEASE.md runs the bundle's scripts directly (`scripts/make-prod-env.sh ...`), and the bundle keeps each file's
// exec bit from the checkout, so every bundled script must be committed executable.
test('every script the bundle ships is committed executable (git mode 100755)', async () => {
  const { BUNDLE_SCRIPTS } = await import('./lib.mjs');
  const repoRoot = path.join(import.meta.dirname, '..', '..');
  for (const rel of BUNDLE_SCRIPTS) {
    const line = execFileSync('git', ['-C', repoRoot, 'ls-files', '-s', `infra/${rel}`], {
      encoding: 'utf8',
    });
    assert.match(
      line,
      /^100755 /,
      `infra/${rel} is committed executable: ${line.trim() || 'not tracked'}`,
    );
  }
});

// The rendered text of one `## ` section of RELEASE.md, up to the next one.
function section(title) {
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const start = notes.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `RELEASE.md has a "## ${title}" section`);
  const end = notes.indexOf('\n## ', start + 1);
  return notes.slice(start, end < 0 ? undefined : end);
}

test('the upgrade dumps stop the app writers, run under set -e and umask 077, and keep only a dump pg_restore can list', () => {
  const up = section('Upgrade');
  const dumpAt = up.indexOf('pg_dump');
  assert.ok(dumpAt >= 0, 'the upgrade takes a pg_dump');
  const before = up.slice(0, dumpAt);
  const stop = before.match(/^\s*\$DC [^\n]* stop ([^\n]*)$/m);
  assert.ok(stop, 'the app writers are stopped before the dump');
  for (const s of ['api', 'worker', 'workspace', 'portal', 'zitadel-api']) {
    assert.ok(stop[1].split(/\s+/).includes(s), `${s} is stopped before the dump`);
  }
  assert.match(before, /^\s*set -e$/m, 'the dump runs under set -e');
  assert.match(before, /^\s*umask 077$/m, 'the dump runs under umask 077');
  // pg_dump writes a temp file; only a dump that pg_restore can list gets the final name.
  const dumpLine = up.slice(dumpAt).split('\n')[0];
  assert.doesNotMatch(dumpLine, /> "\/var\/backups\/bos\/pre-v1\.2\.3-\$db\.dump"$/);
  // --list reads only the table of contents; a dump cut short in a data block still lists. Read it all.
  const listAt = up.indexOf('pg_restore -f /dev/null', dumpAt);
  const publishAt = up.indexOf('ln ', dumpAt);
  assert.ok(listAt > dumpAt, 'the whole dump is read back with pg_restore -f /dev/null');
  assert.ok(publishAt > listAt, 'the checked dump is then renamed to its final name');
});

test('RELEASE.md says how to check the two year-long tokens and how to renew each', () => {
  const t = section('Tokens that expire');
  for (const s of [
    'scripts/token-expiry.sh',
    'ZITADEL_PROVISIONER_TOKEN_EXPIRES',
    'ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION',
    'force-recreate api worker',
    'zitadel-login',
    'calendar',
  ]) {
    assert.ok(t.includes(s), `the section names ${s}`);
  }
  // The check comes before the upgrade, so an operator reads it on the way in.
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const at = notes.indexOf('\n## Tokens that expire\n');
  const upgrade = notes.indexOf('\n## Upgrade\n');
  assert.ok(at >= 0 && at < upgrade, 'the section sits before "## Upgrade"');
});

test('the rollback reads both whole dumps back with pg_restore -f /dev/null before the first dropdb, and stops on any error', () => {
  const rb = section('Rollback');
  const dropAt = rb.indexOf('dropdb');
  assert.ok(dropAt >= 0, 'the rollback drops the databases');
  const before = rb.slice(0, dropAt);
  assert.match(
    before,
    /for db in bos zitadel; do\n[^\n]*pg_restore -f \/dev\/null[^\n]*\n\s*done\n/,
    'both dumps are read in full, in a loop that ends before the first dropdb',
  );
  assert.doesNotMatch(rb, /pg_restore --list/, '--list reads only the table of contents');
  assert.match(before, /^\s*set -e$/m, 'the rollback runs under set -e');
  const restore = rb.slice(dropAt).match(/^[^\n]*pg_restore (?!-f \/dev\/null)[^\n]*$/m);
  assert.ok(restore, 'the rollback restores with pg_restore');
  assert.match(restore[0], /--exit-on-error/, 'pg_restore stops at its first error');
});

test('RELEASE.md requires the Compose version bos-dc.sh checks for, 2.24.4', () => {
  const req = section('Requirements');
  assert.match(req, /Docker Compose v?2\.24\.4 or later/);
  assert.doesNotMatch(req, /2\.24\.0/);
  assert.match(req, /!override/);
});

// bootstrap-prod and restore-drill are in the tools profile; a pull without it leaves the old release's images.
test('the upgrade pulls the tools profile too, as first install does', () => {
  const pull = section('Upgrade').match(/^\s*\$DC ([^\n]*) pull$/m);
  assert.ok(pull, 'the upgrade pulls');
  for (const p of ['core', 'app', 'files', 'tools']) {
    assert.match(pull[1], new RegExp(`--profile ${p}\\b`), `the upgrade pulls --profile ${p}`);
  }
});

// A command whose `\` continuations were lost reads as one line with wide gaps; pasted into a shell it still runs,
// so only the layout shows the damage.
test('no command in a fenced sh block has a run of 4+ spaces, and the make-prod-env.sh command continues with \\', () => {
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const blocks = [...notes.matchAll(/^[ \t]*```sh\n([\s\S]*?)^[ \t]*```$/gm)].map((m) => m[1]);
  assert.ok(blocks.length > 0, 'RELEASE.md has fenced sh blocks');
  for (const line of blocks.flatMap((b) => b.split('\n'))) {
    assert.doesNotMatch(line.trimStart(), / {4,}/, `a run of spaces mid-command: ${line}`);
  }
  const block = blocks.find((b) => b.includes('scripts/make-prod-env.sh --out'));
  assert.ok(block, 'first install runs make-prod-env.sh');
  const lines = block.trimEnd().split('\n');
  const first = lines.findIndex((l) => l.includes('scripts/make-prod-env.sh --out'));
  const command = lines.slice(first);
  assert.ok(command.length > 1, 'the make-prod-env.sh command spans several lines');
  for (const l of command.slice(0, -1)) assert.match(l, / \\$/, `continued with \\: ${l}`);
  assert.doesNotMatch(command.at(-1), /\\$/);
});

// bos-dc.sh refuses a missing env file, and zitadel-api on an empty database would create a new instance.
test('the secrets restore puts the env file back before any $DC, pulls before the PAT, and starts only postgres', () => {
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const start = notes.search(/^#+ Restor[^\n]*secrets/m);
  assert.ok(start >= 0, 'RELEASE.md has a section on restoring the secrets archive');
  const end = notes.indexOf('\n## ', start);
  const restore = notes.slice(start, end < 0 ? undefined : end);
  const envAt = restore.search(/^\s*cp [^\n]*bos\.env/m);
  const dcAt = restore.search(/^\s*\$DC /m);
  assert.ok(envAt >= 0 && dcAt > envAt, 'the env file is back before the first $DC');
  const pullAt = restore.search(/^\s*\$DC [^\n]* pull$/m);
  const patAt = restore.indexOf('run --rm');
  assert.ok(pullAt >= 0 && patAt > pullAt, 'the images are pulled before the PAT goes back');
  // A pgBackRest backup is physical: it is restored into the stopped, empty data volume, and postgres starts after.
  const physicalAt = restore.search(/pgBackRest/);
  const startAt = restore.search(/up -d --wait postgres$/m);
  assert.ok(physicalAt >= 0, 'the restore names the pgBackRest backup');
  assert.ok(startAt >= 0, 'postgres starts alone for a logical restore');
  const physical = restore.slice(physicalAt, restore.indexOf('\n', physicalAt));
  assert.match(
    physical,
    /stopped|before postgres starts/i,
    'the physical restore runs with postgres stopped',
  );
  assert.ok(
    restore.lastIndexOf('logical', startAt) > physicalAt,
    'starting postgres first is only for logical dumps',
  );
  // The start command sits inside the logical bullet (indented under it), never at the step's own level, where
  // someone on the physical path would run it too.
  const startLine = restore.slice(restore.lastIndexOf('\n', startAt) + 1, startAt);
  const logicalBullet = restore.slice(
    restore.lastIndexOf('\n', restore.lastIndexOf('logical', startAt)) + 1,
  );
  const bulletIndent = logicalBullet.match(/^ */)[0].length;
  assert.ok(
    startLine.match(/^ */)[0].length > bulletIndent + 2,
    'the postgres start command is nested under the logical-dump bullet',
  );
  assert.match(
    physical,
    /do not start postgres/i,
    'the physical path says not to start postgres first',
  );
  // postgres's first start creates empty bos and zitadel databases (init-dbs.sh): pg_restore --create needs them
  // dropped, and only after both dumps read back in full.
  const logical = restore.slice(startAt);
  const readAt = logical.indexOf('pg_restore -f /dev/null');
  const dropAt = logical.indexOf('dropdb --force --if-exists');
  const createAt = logical.indexOf('pg_restore --exit-on-error --create -d postgres');
  assert.ok(
    readAt >= 0 && dropAt > readAt && createAt > dropAt,
    'read both dumps, then drop, then restore',
  );
  // A fresh staging directory: the cleanup must not delete what the operator already had in a fixed path.
  assert.match(restore, /mktemp -d/);
  assert.doesNotMatch(restore, /rm -rf \/root\/bos-restore\b/);
});

// bootstrap-prod holds bootstrap-prod.lock in the runtime dir while it runs; a run killed mid-way leaves it behind.
test('the secrets archive leaves out the bootstrap lock, and RELEASE.md says when a left-over lock may be deleted', () => {
  const install = section('First install');
  const tar = install.match(/^[^\n]*tar -czf - [^\n]*zitadel-bootstrap[^\n]*$/m);
  assert.ok(tar, 'first install archives the secrets');
  assert.match(tar[0], /--exclude=var\/lib\/bos\/runtime\/bootstrap-prod\.lock/);
  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const lockNote = notes.match(/^[^\n]*bootstrap-prod\.lock[^\n]*docker ps[^\n]*$/m);
  assert.ok(lockNote, 'RELEASE.md says to check docker ps before deleting a left-over lock');
});

test('the upgrade stops the backup scheduler with the writers, as the rollback does', () => {
  const up = section('Upgrade');
  const stop = up.match(/^[^\n]*\$DC [^\n]* stop [^\n]*$/m);
  assert.ok(stop, 'the upgrade stops services before the dumps');
  assert.match(stop[0], /\bbackup-scheduler\b/);
});

// make-prod-env.sh refuses an env file with no ZITADEL SMTP host and sender, and an instance installed before it
// asked for them has none.
test('upgrade step 1 says an older instance re-runs make-prod-env.sh with --no-zitadel-smtp or its SMTP values', () => {
  const up = section('Upgrade');
  const step1 = up.slice(up.indexOf('\n1. '), up.indexOf('\n2. '));
  assert.match(step1, /--no-zitadel-smtp/);
  assert.match(step1, /--zitadel-smtp-host/);
});

// zitadel-api writes login-client.pat into the bos_zitadel-bootstrap volume only when it first creates the
// instance, so a host rebuilt from backups never gets it again unless the archive carries it.
test('the secrets archive carries login-client.pat, and RELEASE.md says how to put it back for zitadel-login', () => {
  const install = section('First install');
  const tar = install.match(/^[^\n]*tar -czf - [^\n]*zitadel-bootstrap[^\n]*$/m);
  assert.ok(tar, 'first install archives the secrets');
  assert.match(tar[0], /zitadel-bootstrap/, 'the archive includes the bootstrap volume copy');
  const before = install.slice(0, install.indexOf(tar[0]));
  assert.match(before, /zitadel-login cat \/zitadel\/bootstrap\/login-client\.pat/);

  const notes = fs.readFileSync(path.join(stage, 'RELEASE.md'), 'utf8');
  const restoreAt = notes.search(/^#+ Restor[^\n]*secrets/m);
  assert.ok(restoreAt >= 0, 'RELEASE.md has a section on restoring the secrets archive');
  const restore = notes.slice(restoreAt);
  // The compose volume key, so Compose resolves it in the active project (a COMPOSE_PROJECT_NAME override included).
  const run = restore.match(/^[^\n]*\$DC [^\n]* run [^\n]*$/m);
  assert.ok(run, 'the restore writes the PAT with $DC run');
  assert.match(run[0], / -v zitadel-bootstrap:\/restore /, 'it mounts the compose volume key');
  // infra/login/Dockerfile runs the login as uid 1001; infra/scripts/move-admin-pat.sh gives it the file, 0600.
  assert.match(restore, /chown 1001:1001 \/[^\s]*login-client\.pat/);
  // zitadel-login runs with every capability dropped (X-G08): the one-off restore adds back only CHOWN.
  assert.match(
    restore,
    /run --rm --no-deps -T --user 0 --cap-add CHOWN --entrypoint sh -v zitadel-bootstrap:\/restore zitadel-login/,
  );
  assert.match(restore, /chmod 0600 \/[^\s]*login-client\.pat/);
  // After the chown to 1001, root with only CHOWN can no longer change the mode: chmod comes first.
  assert.match(
    restore,
    /chmod 0600 \/[^\s]*login-client\.pat && chown 1001:1001 \/[^\s]*login-client\.pat/,
  );
});

function freshHostRestore() {
  return section('First install').split('### Restoring the secrets archive')[1];
}

test('fresh host renews edge trust before starting the app', () => {
  const restore = freshHostRestore();
  assert.match(
    restore,
    /\$DC --profile core up -d --wait\n[^]*scripts\/export-ca.sh --out \/var\/lib\/bos\/runtime\/caddy-root.crt[^]*docker exec [^\n]* caddy reload --force[^]*\$DC --profile core --profile app --profile files up -d --wait/,
  );
});

test('fresh host restores the off-host upload repository before starting the app', () => {
  const restore = freshHostRestore();
  assert.match(
    restore,
    /bos_files-restic-repo[^]*off-host[^]*\$DC [^\n]*run --rm --no-deps --entrypoint true api[^]*bash backup\/files-backup.sh restore\b[^]*\$DC --profile core --profile app --profile files up -d --wait/,
  );
});

test('secrets are streamed into encryption and decrypted into a guarded recovery directory', () => {
  const install = section('First install');
  assert.match(install, /tar -czf - [^\n]*\|\s*\\?\s*gpg --symmetric --cipher-algo AES256/);
  assert.doesNotMatch(install, /tar -czf ["']?\/var\/backups\/bos/);
  assert.match(freshHostRestore(), /trap 'rm -rf "\$restore"' EXIT[^]*gpg --decrypt[^]*tar -xzf -/);
  assert.match(
    freshHostRestore(),
    /cp -a "\$restore\/var\/lib\/bos\/runtime\/\." \/var\/lib\/bos\/runtime\//,
  );
});

test('upgrade refuses existing dumps before writing', () => {
  assert.match(section('Upgrade'), /\[ ! -e "\$dump" \][^\n]*exit 1[^]*pg_dump/);
});

test('requirements explain registry access and known gaps bound same-host recovery', () => {
  assert.match(section('Requirements'), /GHCR[^]*public[^]*credentials/i);
  assert.match(
    section('Known gaps'),
    /same.host only[^]*off.host[^]*pgbackrest-repo[^]*files-restic-repo[^]*physical restore/i,
  );
  assert.match(freshHostRestore(), /--entrypoint pgbackrest[^]*--stanza=bos[^]* restore/);
});

test('install pairs a nonempty upload snapshot with the database recovery point', () => {
  const drill = section('First install').split('### Restoring')[0];
  assert.match(
    drill,
    /--entrypoint restic backup-scheduler restore "\$snapshot" --target \/tmp\/files-drill --verify/,
  );
  assert.match(drill, /files-backup\.sh backup[^]*restic ls[^]*recovery point/i);
});

test('plaintext staging stays in tmpfs on backup and restore', () => {
  const notes = section('First install');
  for (const variable of ['stage', 'restore']) {
    assert.ok(notes.includes(variable + '=$(mktemp -d -p /dev/shm '));
  }
});

test('upgrade locks before preflight and publishes a unique validated temp without replacement', () => {
  assert.match(
    section('Upgrade'),
    /flock -[a-z]*x[^]*\[ ! -e "\$dump"[^]*mktemp [^]*pg_dump[^]*pg_restore -f \/dev\/null[^]*ln "\$tmp" "\$dump"/,
  );
});

test('RELEASE.md explains the three edge modes and the key that picks them', () => {
  const modes = section('Choose the edge mode');
  assert.match(modes, /BOS_EDGE_MODE/);
  assert.match(
    modes,
    /`edge` \(the default; an env file without the key is `edge`\)[^\n]*compose\.edge\.yaml/,
  );
  assert.match(modes, /`proxy`[^\n]*127\.0\.0\.1:8443/);
  assert.match(
    modes,
    /`standalone`[^\n]*0\.0\.0\.0:80[^\n]*0\.0\.0\.0:443[^\n]*compose\.standalone\.yaml/,
  );
  assert.match(modes, /STANDALONE_TRUSTED_PROXIES[^\n]*Cloudflare/);
  assert.match(section('Requirements'), /Choose the edge mode/);
  assert.doesNotMatch(section('Requirements'), /The host runs the crestiaOS edge/);
});

test('the fresh VPS quick start covers DNS, firewall, Compose, the standalone env file, SMTP and the CA skip', () => {
  const vps = section('Fresh VPS (standalone)');
  assert.match(vps, /A records[^\n]*entry, auth, app, api, portal and mail/);
  assert.match(vps, /no AAAA/i);
  assert.match(vps, /TCP 80 and 443/);
  assert.match(vps, /2\.24\.4/);
  const block = vps.match(/```sh\n([\s\S]*?)```/)?.[1] ?? '';
  for (const flag of [
    '--mode standalone',
    '--acme-email',
    '--allow-any-host',
    '--entry-host',
    '--auth-host',
    '--app-host',
    '--api-host',
    '--portal-host',
    '--mail-host',
    '--runtime-dir /var/lib/bos/runtime',
  ]) {
    assert.ok(block.includes(flag), `the standalone make-prod-env.sh command passes ${flag}`);
  }
  assert.match(vps, /smtp:\/\/user:pass@[^\s`]+:587\?requireTLS=true/);
  assert.match(vps, /smtps:\/\/user:pass@[^\s`]+:465/);
  assert.match(vps, /[Pp]ercent-encode/);
  assert.match(vps, /Skip step 4/);
  assert.match(vps, /steps 13 and 14/);
  const install = section('First install');
  assert.match(install, /\n4\. Edge and proxy modes only[^\n]*\n[^]*scripts\/export-ca\.sh/);
  assert.match(freshHostRestore(), /\n6\. Edge and proxy modes only/);
});

test('migrations and the three database checks run before the writers start', () => {
  const up = section('Upgrade');
  const dumpAt = up.indexOf('pg_dump');
  const migrateAt = up.indexOf('run --rm --no-deps migrate');
  const checksAt = up.indexOf('check-tenancy check-audit check-rls');
  const reopenAt = up.indexOf(
    '$DC --profile core --profile app --profile files up -d --wait',
    migrateAt,
  );

  assert.ok(migrateAt >= 0, 'the migrations run separately with writers stopped');
  assert.ok(checksAt >= 0, 'all three database checks run before the writers start');
  assert.ok(
    dumpAt < migrateAt && migrateAt < reopenAt,
    'migrations run after the dump and before reopen',
  );
  assert.ok(checksAt < reopenAt, 'the database checks run before reopen');
});

test('the upgrade names the last safe point at the step that starts the writers', () => {
  const up = section('Upgrade');
  const startAt = up.indexOf('\n5. ');
  const reopenAt = up.indexOf('up -d --wait', startAt);

  assert.ok(startAt >= 0, 'the new step 5 starts the writers');
  assert.ok(reopenAt > startAt, 'step 5 contains the command that starts the writers');
  assert.match(up.slice(startAt, reopenAt), /last safe point/i);
});

test('the rollback states the last safe point and what to enter again by hand', () => {
  const rollback = section('Rollback');

  assert.ok(rollback.includes('### Last safe point'));
  assert.ok(rollback.includes('Only Kuu decides a rollback after that point'));
  for (const text of [
    'documents issued',
    'payments recorded',
    'bank actions',
    'rehearse-rollback.sh',
  ]) {
    assert.ok(rollback.includes(text), `the rollback covers ${text}`);
  }
  assert.ok(rollback.indexOf('### Last safe point') < rollback.indexOf('dropdb'));
});

test('the upgrade reinstalls the restore drill timer', () => {
  assert.ok(section('Upgrade').includes('bash backup/install-drill-timer.sh'));
});
