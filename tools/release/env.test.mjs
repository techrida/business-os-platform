import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEnvExample,
  collectEnvUsage,
  diffKeys,
  envKeySet,
  parseEnvExample,
  parseInterpolations,
  parseMakeProdEnvKeys,
  renderTemplate,
} from './lib.mjs';

const ENV_EXAMPLE = `# Header comment.

# ---------------------------------------------------------------- Postgres
# Superuser password.
POSTGRES_PASSWORD=
# Optional limits.
# DB_LOCK_TIMEOUT_MS=5000
# DB_IDLE_IN_TX_TIMEOUT_MS=30000
# Public hostnames.
# AUTH_HOST=auth.localhost
# APP_HOST=app.localhost
# Mail. Single-quote it.
# SMTP_URL='smtps://user:pass@smtp.example.com:465'
LOG_LEVEL=info
`;

const MAKE_PROD_ENV = `set_key AUTH_HOST "$auth_host"
set_key SMTP_URL "$(literal "$smtp_url")"
secret_keys=(
  POSTGRES_PASSWORD RESTIC_PASSWORD
  FIELD_ENC_KEYS
)
`;

const model = {
  'x-ca': { source: '${CA_PATH:-../../.dev/ca.crt}' },
  configs: { prom: { content: 'port ${PROM_PORT:?set it}' } },
  services: {
    postgres: {
      environment: { POSTGRES_PASSWORD: '${POSTGRES_PASSWORD:?set it}', ESC: 'a$$NOT_A_VAR' },
    },
    api: {
      environment: {
        LOG_LEVEL: '${LOG_LEVEL:-info}',
        LOCK: '${DB_LOCK_TIMEOUT_MS:-5000}',
        URL: 'https://${AUTH_HOST}/x',
        SMTP: '${SMTP_URL}',
        NEW: '$UNDOCUMENTED_KEY',
      },
    },
    k6: { environment: { K6: '${K6_ONLY_KEY}' } },
  },
};

test('parseInterpolations handles defaults, required, nesting, bare $VAR and $$ escapes', () => {
  assert.deepEqual(parseInterpolations('${A}'), [{ name: 'A', required: true }]);
  assert.deepEqual(parseInterpolations('${A:-x}'), [{ name: 'A', required: false }]);
  assert.deepEqual(parseInterpolations('${A-x}'), [{ name: 'A', required: false }]);
  assert.deepEqual(parseInterpolations('${A:?msg with } }'), [{ name: 'A', required: true }]);
  assert.deepEqual(parseInterpolations('${A:-${B:-${C}}}/z'), [
    { name: 'A', required: false },
    { name: 'B', required: false },
    { name: 'C', required: false },
  ]);
  assert.deepEqual(parseInterpolations('${A:-${B:?must}}'), [
    { name: 'A', required: false },
    { name: 'B', required: true },
  ]);
  assert.deepEqual(parseInterpolations('pre $A post'), [{ name: 'A', required: true }]);
  assert.deepEqual(parseInterpolations('$$A $${B} cost $5'), []);
});

test('missing env key is a violation naming the key; documented keys pass', () => {
  const usage = collectEnvUsage(model);
  const { violations } = buildEnvExample({
    usage,
    exampleKeys: parseEnvExample(ENV_EXAMPLE),
    prodEnvKeys: parseMakeProdEnvKeys(MAKE_PROD_ENV),
    tag: 'v1.0.0',
  });
  assert.equal(violations.length, 3);
  assert.match(violations.join('\n'), /env key CA_PATH is interpolated by x-ca/);
  assert.match(violations.join('\n'), /env key PROM_PORT is interpolated by config prom/);
  assert.match(violations.join('\n'), /env key UNDOCUMENTED_KEY is interpolated by service api/);
  assert.doesNotMatch(violations.join('\n'), /K6_ONLY_KEY|NOT_A_VAR|LOG_LEVEL|AUTH_HOST/);
});

test('no violations when every interpolated key is documented', () => {
  const m = {
    services: { api: { environment: { A: '${LOG_LEVEL:-info}', B: '${RESTIC_PASSWORD}' } } },
  };
  const { violations } = buildEnvExample({
    usage: collectEnvUsage(m),
    exampleKeys: parseEnvExample(ENV_EXAMPLE),
    prodEnvKeys: parseMakeProdEnvKeys(MAKE_PROD_ENV),
    tag: 'v1.0.0',
  });
  assert.deepEqual(violations, []);
});

test('env.example output: no values, one marker per key, reused comments, never a commented assignment', () => {
  const { text, keys } = buildEnvExample({
    usage: collectEnvUsage(model),
    exampleKeys: parseEnvExample(ENV_EXAMPLE),
    prodEnvKeys: parseMakeProdEnvKeys(MAKE_PROD_ENV),
    tag: 'v1.0.0',
  });
  const lines = text.split('\n');
  for (const line of lines) {
    if (line === '' || line.startsWith('#')) continue;
    assert.match(line, /^[A-Z_][A-Z0-9_]*=$/, line);
  }
  for (const line of lines) assert.doesNotMatch(line, /^#\s*[A-Z_][A-Z0-9_]*=/, line);
  assert.doesNotMatch(text, /smtps:\/\/|auth\.localhost|5000|info/);
  const markerOf = (key) => lines[lines.indexOf(`${key}=`) - 1];
  assert.equal(markerOf('POSTGRES_PASSWORD'), '# never-change-after-install');
  assert.equal(markerOf('RESTIC_PASSWORD'), '# never-change-after-install');
  assert.equal(markerOf('AUTH_HOST'), '# required');
  assert.equal(markerOf('SMTP_URL'), '# required');
  assert.equal(markerOf('PROM_PORT'), '# required');
  assert.equal(markerOf('LOG_LEVEL'), '# optional');
  assert.equal(markerOf('DB_LOCK_TIMEOUT_MS'), '# optional');
  assert.equal(lines[lines.indexOf('POSTGRES_PASSWORD=') - 2], '# Superuser password.');
  assert.equal(lines[lines.indexOf('DB_LOCK_TIMEOUT_MS=') - 2], '# Optional limits.');
  assert.match(
    lines[lines.indexOf('LOG_LEVEL=') - 2],
    /Used by service api/,
    'uncommented key must not borrow a commented group comment',
  );
  assert.equal(lines[lines.indexOf('SMTP_URL=') - 2], '# Mail. Single-quote it.');
  assert.match(
    lines[lines.indexOf('FIELD_ENC_KEYS=') - 2],
    /Set by infra\/scripts\/make-prod-env\.sh/,
  );
  assert.match(lines[lines.indexOf('UNDOCUMENTED_KEY=') - 2], /Used by service api/);
  assert.ok(!keys.includes('K6_ONLY_KEY'));
  for (const key of keys) assert.equal(lines.filter((l) => l === `${key}=`).length, 1, key);
});

test('parseMakeProdEnvKeys reads set_key calls and the secret_keys array', () => {
  assert.deepEqual([...parseMakeProdEnvKeys(MAKE_PROD_ENV)].sort(), [
    'AUTH_HOST',
    'FIELD_ENC_KEYS',
    'POSTGRES_PASSWORD',
    'RESTIC_PASSWORD',
    'SMTP_URL',
  ]);
});

test('env key diff between releases', () => {
  const prev = envKeySet('A=\n# B=1\n', 'set_key C x\n');
  const cur = envKeySet('A=\nD=\n', 'set_key C x\n');
  assert.deepEqual(diffKeys(prev, cur), { added: ['D'], removed: ['B'] });
});

test('renderTemplate fails on a placeholder without a value', () => {
  assert.equal(renderTemplate('a {{tag}} b', { tag: 'v1' }), 'a v1 b');
  assert.throws(() => renderTemplate('{{nope}}', {}), /nope/);
});
