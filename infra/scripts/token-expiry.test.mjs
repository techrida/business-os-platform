// Run: node --test infra/scripts/token-expiry.test.mjs
// token-expiry.sh reports the days left on the two year-long ZITADEL tokens of a production install. It reads the
// env files as text (never sourcing them) and must never print a token. BOS_NOW pins the clock; every value here is
// made up, and the api env file carries a fake token that no outcome may print.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const repoRoot = path.join(import.meta.dirname, '..', '..');
const script = path.join(import.meta.dirname, 'token-expiry.sh');

const NOW = '2027-01-01T00:00:00Z';
const LOGIN = 'ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION';
const API = [
  'ZITADEL_PROVISIONER_TOKEN=fake-token-value-123',
  'ZITADEL_PROVISIONER_TOKEN_EXPIRES=2027-11-20T08:00:00.000Z',
];

function run({ env, api = API, now = NOW }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'token-expiry-'));
  try {
    const lines = (rows) => `${rows.map((line) => line.replaceAll('$DIR', dir)).join('\n')}\n`;
    writeFileSync(path.join(dir, 'bos.env'), lines(env));
    if (api !== null) writeFileSync(path.join(dir, 'zitadel-api.env'), lines(api));
    return spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, BOS_ENV_FILE: path.join(dir, 'bos.env'), BOS_NOW: now },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('two tokens with a year left: exit 0, one ok line each', () => {
  const r = run({ env: [`${LOGIN}=2027-12-01T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /^ok {5}login client token \(ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION\): expires 2027-12-01, 334 days left$/m,
  );
  assert.match(
    r.stdout,
    /^ok {5}provisioner token \(ZITADEL_PROVISIONER_TOKEN_EXPIRES\): expires 2027-11-20, 323 days left$/m,
  );
});

test('a token with fewer than 30 days: exit 1 and RENEW', () => {
  const r = run({ env: [`${LOGIN}=2027-01-20T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"] });
  assert.equal(r.status, 1, r.stderr);
  assert.match(
    r.stdout,
    /^RENEW {2}login client token .*19 days left\. Renew it now: RELEASE\.md, "Tokens that expire"\.$/m,
  );
});

test('an expired token: exit 1 and EXPIRED', () => {
  const r = run({
    env: [`${LOGIN}=2027-12-01T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"],
    api: [
      'ZITADEL_PROVISIONER_TOKEN=fake-token-value-123',
      'ZITADEL_PROVISIONER_TOKEN_EXPIRES=2026-12-15T00:00:00.000Z',
    ],
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(
    r.stdout,
    /^EXPIRED provisioner token \(ZITADEL_PROVISIONER_TOKEN_EXPIRES\): expired on 2026-12-15\./m,
  );
});

test('never prints a token, in any outcome', () => {
  const env = [`${LOGIN}=2027-12-01T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"];
  const runs = [
    run({ env }),
    run({
      env,
      api: [
        'ZITADEL_PROVISIONER_TOKEN=fake-token-value-123',
        'ZITADEL_PROVISIONER_TOKEN_EXPIRES=2026-12-15T00:00:00.000Z',
      ],
    }),
    run({ env, api: ['ZITADEL_PROVISIONER_TOKEN=fake-token-value-123'] }),
  ];
  assert.deepEqual(
    runs.map((r) => r.status),
    [0, 1, 2],
  );
  for (const r of runs) {
    assert.ok(!r.stdout.includes('fake-token-value-123'), r.stdout);
    assert.ok(!r.stderr.includes('fake-token-value-123'), r.stderr);
  }
});

test('a missing key, file or date: exit 2 with the key named', () => {
  const cases = [
    [{ env: ["BOS_ZITADEL_ENV_DIR='$DIR'"] }, /ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION is not set/],
    [
      { env: [`${LOGIN}=2027-12-01T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"], api: null },
      /cannot read/,
    ],
    [
      {
        env: [`${LOGIN}=2027-12-01T00:00:00Z`, "BOS_ZITADEL_ENV_DIR='$DIR'"],
        api: ['ZITADEL_PROVISIONER_TOKEN=fake-token-value-123'],
      },
      /ZITADEL_PROVISIONER_TOKEN_EXPIRES is not set/,
    ],
    [
      { env: [`${LOGIN}=soon`, "BOS_ZITADEL_ENV_DIR='$DIR'"] },
      /ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION is not a date/,
    ],
  ];
  for (const [input, re] of cases) {
    const r = run(input);
    assert.equal(r.status, 2, JSON.stringify(input));
    assert.match(r.stderr, re, JSON.stringify(input));
  }
});

test('reads quoted values and falls back to BOS_RUNTIME_DIR', () => {
  const r = run({ env: [`${LOGIN}="2027-12-01T00:00:00Z"`, "BOS_RUNTIME_DIR='$DIR'"] });
  assert.equal(r.status, 0, r.stderr);
});

test('the script is committed executable', () => {
  const line = execFileSync(
    'git',
    ['-C', repoRoot, 'ls-files', '-s', 'infra/scripts/token-expiry.sh'],
    {
      encoding: 'utf8',
    },
  );
  assert.match(line, /^100755 /);
});
