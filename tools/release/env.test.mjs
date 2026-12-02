import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEnvExample,
  collectEnvUsage,
  diffKeys,
  envKeySet,
  mergeEnvUsage,
  migrationChanges,
  parseEnvExample,
  parseInterpolations,
  parseMakeProdEnvKeys,
  parseMakeProdEnvOptionalKeys,
  releaseNotesVars,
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

test('a copied comment that mentions mailpit, personas or .dev is replaced by a generated one', () => {
  const example = `# Dev SMTP goes to mailpit on 1025.
SMTP_URL=
# Seed users from .dev/personas.json.
SEED_FILE=
# Defaults to ../../.dev when unset.
RUNTIME_DIR=
# Personas for local logins.
LOGIN_HINT=
# Public host, for example app.dev.example.com.
APP_HOST=
# Mounted from .devcontainer in VS Code.
EDITOR_DIR=
`;
  const m = {
    services: {
      api: {
        environment: Object.fromEntries(
          ['SMTP_URL', 'SEED_FILE', 'RUNTIME_DIR', 'LOGIN_HINT', 'APP_HOST', 'EDITOR_DIR'].map(
            (k) => [k, `\${${k}}`],
          ),
        ),
      },
    },
  };
  const { text, violations } = buildEnvExample({
    usage: collectEnvUsage(m),
    exampleKeys: parseEnvExample(example),
    prodEnvKeys: new Set(),
    tag: 'v1.0.0',
  });
  assert.deepEqual(violations, []);
  const lines = text.split('\n');
  const commentOf = (key) => lines[lines.indexOf(`${key}=`) - 2];
  for (const key of ['SMTP_URL', 'SEED_FILE', 'RUNTIME_DIR', 'LOGIN_HINT'])
    assert.equal(commentOf(key), '# Used by service api.', key);
  assert.equal(commentOf('APP_HOST'), '# Public host, for example app.dev.example.com.');
  assert.equal(commentOf('EDITOR_DIR'), '# Mounted from .devcontainer in VS Code.');
  assert.doesNotMatch(text, /mailpit|personas|\.dev\//i);
});

test('migrations: only added .sql files are listed; any other change to a .sql file is a violation', () => {
  const diff = [
    'A',
    'packages/db/migrations/0002_c.sql',
    'M',
    'packages/db/migrations/meta/_journal.json',
    'A',
    'packages/db/migrations/meta/0002_snapshot.json',
    'M',
    'packages/db/migrations/0000_a.sql',
    'D',
    'packages/db/migrations/0001_b.sql',
    'A',
    'packages/db/migrations/0001_b2.sql',
    '',
  ].join('\0');
  assert.deepEqual(migrationChanges(diff, 'v0.5.0'), {
    migrations: ['0001_b2.sql', '0002_c.sql'],
    violations: [
      'migration packages/db/migrations/0000_a.sql: status M since v0.5.0; released migrations must never change, add a new one',
      'migration packages/db/migrations/0001_b.sql: status D since v0.5.0; released migrations must never change, add a new one',
    ],
  });
  assert.deepEqual(migrationChanges('', 'v0.5.0'), { migrations: [], violations: [] });
  const tree = [
    'packages/db/migrations/0001_b.sql',
    'packages/db/migrations/0000_a.sql',
    'packages/db/migrations/meta/_journal.json',
    '',
  ].join('\0');
  assert.deepEqual(migrationChanges(tree, null), {
    migrations: ['0000_a.sql', '0001_b.sql'],
    violations: [],
  });
});

test('release notes: manual steps file when present, otherwise an explicit "none recorded" line', () => {
  const base = {
    tag: 'v0.5.2',
    commit: 'abc',
    date: '2026-12-01',
    images: [],
    prevTag: null,
    migrations: [],
    envDiff: null,
  };
  assert.equal(
    releaseNotesVars(base).manual_steps,
    'No release-specific manual steps were recorded for v0.5.2.',
  );
  assert.equal(
    releaseNotesVars({ ...base, manualSteps: '  \n' }).manual_steps,
    'No release-specific manual steps were recorded for v0.5.2.',
  );
  assert.equal(
    releaseNotesVars({ ...base, manualSteps: '- Run the backfill.\n' }).manual_steps,
    '- Run the backfill.',
  );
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

// The bundle ships two alternative models (edge and standalone): a key only one of them requires is optional overall.
test('mergeEnvUsage requires a key only when every model requires it, and keeps every user', () => {
  const edge = collectEnvUsage({
    services: { api: { environment: { A: '${AUTH_HOST:?set}', T: '${CADDY_TLS:-internal}' } } },
  });
  const standalone = collectEnvUsage({
    services: {
      api: { environment: { A: '${AUTH_HOST:?set}' } },
      caddy: {
        environment: { T: '${CADDY_ACME_EMAIL:?set it}', P: '${STANDALONE_TRUSTED_PROXIES:-}' },
      },
    },
  });
  const merged = mergeEnvUsage([edge, standalone]);
  assert.equal(merged.get('AUTH_HOST').required, true);
  assert.equal(merged.get('CADDY_ACME_EMAIL').required, false);
  assert.equal(merged.get('STANDALONE_TRUSTED_PROXIES').required, false);
  assert.equal(merged.get('CADDY_TLS').required, false);
  assert.deepEqual([...merged.get('CADDY_ACME_EMAIL').users], ['service caddy']);
  // One model alone keeps its own markers.
  assert.equal(mergeEnvUsage([standalone]).get('CADDY_ACME_EMAIL').required, true);
});

test('optional_key keys reach env.example marked optional, even when no compose file reads them', () => {
  const script = `${MAKE_PROD_ENV}optional_key() { set_key "$@"; }
optional_key ZITADEL_SMTP_USER "$(literal "$u")"
if [ -n "$m" ]; then
  optional_key BOS_EDGE_MODE "$mode"
fi
`;
  const optional = parseMakeProdEnvOptionalKeys(script);
  assert.deepEqual([...optional].sort(), ['BOS_EDGE_MODE', 'ZITADEL_SMTP_USER']);
  assert.equal(parseMakeProdEnvKeys(script).has('BOS_EDGE_MODE'), false);
  const { text, violations } = buildEnvExample({
    usage: collectEnvUsage({ services: {} }),
    exampleKeys: parseEnvExample(ENV_EXAMPLE),
    prodEnvKeys: parseMakeProdEnvKeys(script),
    optionalEnvKeys: optional,
    tag: 'v1.0.0',
  });
  assert.deepEqual(violations, []);
  const lines = text.split('\n');
  assert.equal(lines[lines.indexOf('BOS_EDGE_MODE=') - 1], '# optional');
  assert.match(
    lines[lines.indexOf('BOS_EDGE_MODE=') - 2],
    /Set by infra\/scripts\/make-prod-env\.sh/,
  );
  assert.equal(lines[lines.indexOf('AUTH_HOST=') - 1], '# required');
  assert.ok(envKeySet('', script).has('BOS_EDGE_MODE'), 'release notes diff the optional keys too');
});
