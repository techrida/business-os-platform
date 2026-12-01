// Run: node --test infra/scripts/make-prod-env.test.mjs
// Drives the real make-prod-env.sh in a temp directory. HOME and XDG_STATE_HOME point into it, so a default runtime
// directory never lands in the real home.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseMakeProdEnvKeys } from '../../tools/release/lib.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'make-prod-env.sh');

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'bos-make-prod-env-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(dir, args, { input, env = {} } = {}) {
  const r = spawnSync('bash', [script, '--out', join(dir, '.env'), ...args], {
    cwd: dir,
    input,
    env: {
      ...process.env,
      HOME: join(dir, 'home'),
      XDG_STATE_HOME: join(dir, 'state'),
      ...env,
    },
    encoding: 'utf8',
  });
  return { ...r, output: `${r.stdout}\n${r.stderr}` };
}

const readEnv = (dir) => readFileSync(join(dir, '.env'), 'utf8');

const SMTP_PASSWORD = 'zs-Pa$$w0rd-7c1e';
const smtpArgs = (dir) => {
  const file = join(dir, 'zitadel-smtp-password');
  writeFileSync(file, `${SMTP_PASSWORD}\n`, { mode: 0o600 });
  return [
    '--zitadel-smtp-host',
    'smtp.example.com:587',
    '--zitadel-smtp-from',
    'login@example.com',
    '--zitadel-smtp-from-name',
    'Business OS',
    '--zitadel-smtp-user',
    'mailer',
    '--zitadel-smtp-password-file',
    file,
  ];
};

test('without ZITADEL SMTP host and sender make-prod-env.sh refuses and writes no .env', () =>
  withDir((dir) => {
    const r = run(dir, []);
    assert.equal(r.status, 2, r.output);
    assert.match(r.stderr, /ZITADEL_SMTP_HOST/);
    assert.match(r.stderr, /--no-zitadel-smtp/);
    assert.equal(existsSync(join(dir, '.env')), false);
  }));

test('--no-zitadel-smtp writes the .env and warns that ZITADEL will send no invites or resets', () =>
  withDir((dir) => {
    const r = run(dir, ['--no-zitadel-smtp']);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stderr, /never send invites or password resets/);
    const env = readEnv(dir);
    assert.match(env, /^ZITADEL_MASTERKEY=/m);
    // A sender name or TLS setting alone is a partial mail setting, which ZITADEL's first-instance setup refuses.
    for (const key of ['HOST', 'FROM', 'FROM_NAME', 'TLS', 'USER', 'PASSWORD']) {
      assert.match(
        env,
        new RegExp(`^ZITADEL_SMTP_${key}=$`, 'm'),
        `ZITADEL_SMTP_${key} is not empty`,
      );
    }
  }));

test('the ZITADEL SMTP flags land in the .env single-quoted, the password from a file, never printed', () =>
  withDir((dir) => {
    const r = run(dir, smtpArgs(dir));
    assert.equal(r.status, 0, r.output);
    const env = readEnv(dir);
    assert.match(env, /^ZITADEL_SMTP_HOST='smtp\.example\.com:587'$/m);
    assert.match(env, /^ZITADEL_SMTP_FROM='login@example\.com'$/m);
    assert.match(env, /^ZITADEL_SMTP_FROM_NAME='Business OS'$/m);
    assert.match(env, /^ZITADEL_SMTP_TLS=true$/m);
    assert.match(env, /^ZITADEL_SMTP_USER='mailer'$/m);
    assert.ok(
      env.includes(`ZITADEL_SMTP_PASSWORD='${SMTP_PASSWORD}'\n`),
      'password written literally',
    );
    assert.equal(r.output.includes(SMTP_PASSWORD), false, 'the password was printed');
  }));

test('the ZITADEL SMTP password can come from a piped stdin, and --zitadel-smtp-tls false is kept', () =>
  withDir((dir) => {
    const args = smtpArgs(dir);
    args[args.indexOf('--zitadel-smtp-password-file') + 1] = '-';
    const r = run(dir, [...args, '--zitadel-smtp-tls', 'false'], { input: `${SMTP_PASSWORD}\n` });
    assert.equal(r.status, 0, r.output);
    const env = readEnv(dir);
    assert.ok(env.includes(`ZITADEL_SMTP_PASSWORD='${SMTP_PASSWORD}'\n`));
    assert.match(env, /^ZITADEL_SMTP_TLS=false$/m);
    assert.equal(r.output.includes(SMTP_PASSWORD), false);
  }));

test('a ZITADEL SMTP password on the command line is refused in both spellings and never echoed', () =>
  withDir((dir) => {
    const base = smtpArgs(dir).slice(0, 4);
    for (const args of [
      [...base, '--zitadel-smtp-password', SMTP_PASSWORD],
      [...base, `--zitadel-smtp-password=${SMTP_PASSWORD}`],
    ]) {
      const r = run(dir, args);
      assert.equal(r.status, 2, r.output);
      assert.match(r.stderr, /--zitadel-smtp-password is refused/);
      assert.equal(r.output.includes(SMTP_PASSWORD), false, 'the password was echoed');
      assert.equal(existsSync(join(dir, '.env')), false);
    }
  }));

test('the ZITADEL SMTP checks refuse a bad TLS value and two readers of stdin', () =>
  withDir((dir) => {
    const bad = run(dir, [...smtpArgs(dir), '--zitadel-smtp-tls', 'yes']);
    assert.equal(bad.status, 2, bad.output);
    assert.match(bad.stderr, /--zitadel-smtp-tls must be true or false/);
    const args = smtpArgs(dir);
    args[args.indexOf('--zitadel-smtp-password-file') + 1] = '-';
    const both = run(dir, [...args, '--smtp-url-file', '-'], { input: 'x\n' });
    assert.equal(both.status, 2, both.output);
    assert.match(both.stderr, /only one of .* can read stdin/);
  }));

test('host and sender already in the .env satisfy the check on a re-run', () =>
  withDir((dir) => {
    writeFileSync(
      join(dir, '.env'),
      "ZITADEL_SMTP_HOST='smtp.example.com:465'\nZITADEL_SMTP_FROM='login@example.com'\n",
      { mode: 0o600 },
    );
    const r = run(dir, []);
    assert.equal(r.status, 0, r.output);
    assert.match(readEnv(dir), /^ZITADEL_SMTP_HOST='smtp\.example\.com:465'$/m);
  }));

test('an existing ZITADEL SMTP password with a $ outside single quotes is refused without echoing it', () =>
  withDir((dir) => {
    // A user too: a password alone is refused for that reason instead.
    const smtp =
      "ZITADEL_SMTP_HOST='smtp.example.com:465'\nZITADEL_SMTP_FROM='login@example.com'\nZITADEL_SMTP_USER='mailer'\n";
    for (const line of ['ZITADEL_SMTP_PASSWORD=zs-p$ecret', 'ZITADEL_SMTP_PASSWORD="zs-p$ecret"']) {
      writeFileSync(join(dir, '.env'), `${smtp}${line}\n`, { mode: 0o600 });
      const r = run(dir, []);
      assert.equal(r.status, 2, `${line}: ${r.output}`);
      assert.match(r.stderr, /ZITADEL_SMTP_PASSWORD in .* holds a \$ outside single quotes/);
      assert.equal(r.output.includes('p$ecret'), false, 'the password was echoed');
    }
    writeFileSync(join(dir, '.env'), `${smtp}ZITADEL_SMTP_PASSWORD='zs-p$ecret'\n`, {
      mode: 0o600,
    });
    assert.equal(run(dir, []).status, 0);
  }));

// ZITADEL's first-instance setup takes a user and a password together; one without the other is a broken login to
// the mail server, fixed for good once the instance exists. A value already in the .env counts.
test('the ZITADEL SMTP user and password are given both or neither, counting the existing .env', () =>
  withDir((dir) => {
    const args = smtpArgs(dir);
    const base = args.slice(0, 4);
    const user = args.slice(
      args.indexOf('--zitadel-smtp-user'),
      args.indexOf('--zitadel-smtp-user') + 2,
    );
    const pass = args.slice(args.indexOf('--zitadel-smtp-password-file'));
    const smtp =
      "ZITADEL_SMTP_HOST='smtp.example.com:587'\nZITADEL_SMTP_FROM='login@example.com'\n";
    for (const [seed, flags] of [
      ['', [...base, ...user]],
      ['', [...base, ...pass]],
      [`${smtp}ZITADEL_SMTP_USER='mailer'\n`, []],
      [`${smtp}ZITADEL_SMTP_PASSWORD='${SMTP_PASSWORD}'\n`, []],
    ]) {
      rmSync(join(dir, '.env'), { force: true });
      if (seed) writeFileSync(join(dir, '.env'), seed, { mode: 0o600 });
      const r = run(dir, flags);
      const what = `${JSON.stringify(seed)} ${flags.join(' ')}`;
      assert.equal(r.status, 2, `${what}: ${r.output}`);
      assert.match(r.stderr, /ZITADEL_SMTP_USER and ZITADEL_SMTP_PASSWORD/, what);
      assert.equal(r.output.includes(SMTP_PASSWORD), false, 'the password was printed');
      if (seed) assert.equal(readEnv(dir), seed, `${what}: the .env changed`);
      else assert.equal(existsSync(join(dir, '.env')), false, `${what}: an .env was written`);
    }
    for (const [seed, flags] of [
      [`${smtp}ZITADEL_SMTP_USER='mailer'\n`, pass],
      [`${smtp}ZITADEL_SMTP_PASSWORD='${SMTP_PASSWORD}'\n`, user],
    ]) {
      writeFileSync(join(dir, '.env'), seed, { mode: 0o600 });
      const r = run(dir, flags);
      assert.equal(r.status, 0, `${JSON.stringify(seed)}: ${r.output}`);
      assert.match(readEnv(dir), /^ZITADEL_SMTP_USER='mailer'$/m);
      assert.ok(readEnv(dir).includes(`ZITADEL_SMTP_PASSWORD='${SMTP_PASSWORD}'\n`));
      assert.equal(r.output.includes(SMTP_PASSWORD), false, 'the password was printed');
    }
  }));

test('the release bundle marks the ZITADEL SMTP host, sender, name and TLS required, not user or password', () => {
  const keys = parseMakeProdEnvKeys(readFileSync(script, 'utf8'));
  for (const k of [
    'ZITADEL_SMTP_HOST',
    'ZITADEL_SMTP_FROM',
    'ZITADEL_SMTP_FROM_NAME',
    'ZITADEL_SMTP_TLS',
  ]) {
    assert.ok(keys.has(k), `${k} is not set by make-prod-env.sh`);
  }
  for (const k of ['ZITADEL_SMTP_USER', 'ZITADEL_SMTP_PASSWORD']) {
    assert.equal(keys.has(k), false, `${k} would be marked required`);
  }
});

// A host and sender in the .env already, so these runs pass the ZITADEL SMTP check on any version of the script.
const seedSmtp = (dir) =>
  writeFileSync(
    join(dir, '.env'),
    "ZITADEL_SMTP_HOST='smtp.example.com:587'\nZITADEL_SMTP_FROM='login@example.com'\n",
    { mode: 0o600 },
  );

test('make-prod-env.sh prints where BOS_RUNTIME_DIR is and warns when it is under the home directory', () =>
  withDir((dir) => {
    seedSmtp(dir);
    const inHome = join(dir, 'home', 'runtime');
    const r = run(dir, ['--runtime-dir', inHome]);
    assert.equal(r.status, 0, r.output);
    assert.ok(r.output.includes(`BOS_RUNTIME_DIR is ${realpathSync(inHome)}`), r.output);
    assert.match(r.stderr, /WARNING: BOS_RUNTIME_DIR .* is under a home directory/);
    assert.match(r.stderr, /--runtime-dir \/var\/lib\/bos\/runtime/);
  }));

test('a runtime dir outside any home directory is printed without the warning', () =>
  withDir((dir) => {
    seedSmtp(dir);
    const outside = join(dir, 'var-lib-bos', 'runtime');
    const r = run(dir, ['--runtime-dir', outside]);
    assert.equal(r.status, 0, r.output);
    assert.ok(r.output.includes(`BOS_RUNTIME_DIR is ${realpathSync(outside)}`), r.output);
    assert.doesNotMatch(r.output, /under a home directory/);
  }));

test('make-prod-env.sh prints the admin.pat expiry date and says to make the .env on install day', () =>
  withDir((dir) => {
    seedSmtp(dir);
    const r = run(dir, ['--pat-expiration', '2027-03-04T00:00:00Z']);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /admin\.pat .*2027-03-04T00:00:00Z/);
    assert.match(r.output, /install day/);
    assert.match(r.output, /bootstrap and finalize must finish before 2027-03-04T00:00:00Z/);
    // A re-run reports the date already in the .env, not a fresh default.
    const again = run(dir, []);
    assert.match(again.output, /finish before 2027-03-04T00:00:00Z/);
  }));

// A `sync` on PATH that logs each call: for a file argument, that it was a regular file then (the temp file before
// the rename); for a directory, whether .env was already in it (after the rename). `refuseArgs` makes it fail when
// given an argument, as a sync without file support would.
function runWithSyncLog(dir, refuseArgs) {
  const bin = join(dir, 'bin');
  const log = join(dir, 'sync.log');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'sync'),
    `#!/usr/bin/env bash
if [ $# -eq 0 ]; then echo bare >>'${log}'; exit 0; fi
${refuseArgs ? 'exit 1' : ''}
for a in "$@"; do
  if [ -f "$a" ]; then echo "file $a" >>'${log}';
  elif [ -d "$a" ]; then echo "dir $a env=$([ -f "$a/.env" ] && echo yes || echo no)" >>'${log}';
  else echo "missing $a" >>'${log}'; fi
done
`,
    { mode: 0o755 },
  );
  seedSmtp(dir);
  const r = run(dir, [], { env: { PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(r.status, 0, r.output);
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
}

test('make-prod-env.sh syncs the temp file before the rename and the directory after it', () =>
  withDir((dir) => {
    const calls = runWithSyncLog(dir, false);
    const fileAt = calls.findIndex((l) => l.startsWith(`file ${join(dir, '.env.make-prod.')}`));
    const dirAt = calls.findIndex((l) => l === `dir ${dir} env=yes`);
    assert.ok(fileAt >= 0, `no sync of the temp file: ${calls.join('; ')}`);
    assert.ok(dirAt > fileAt, `no sync of the directory after the rename: ${calls.join('; ')}`);
  }));

test('make-prod-env.sh falls back to a bare sync where sync takes no file arguments', () =>
  withDir((dir) => {
    const calls = runWithSyncLog(dir, true);
    assert.deepEqual(calls, ['bare', 'bare']);
  }));
