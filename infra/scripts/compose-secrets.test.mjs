// Run: node --test infra/scripts/compose-secrets.test.mjs
// A secret in a container's command, entrypoint or health check is readable by anyone who can list host processes
// or run `docker inspect`. Renders the prod stack with every secret set to its own sentinel and looks for them there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const composeDir = join(repo, 'infra', 'compose');
const files = ['compose.yaml', 'compose.prod.yaml'];
const hasDockerCompose =
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

// The generated secrets (make-prod-env.sh's secret_keys) plus the operator-supplied ones.
function secretNames() {
  const script = readFileSync(join(repo, 'infra/scripts/make-prod-env.sh'), 'utf8');
  const list = /secret_keys=\(([\s\S]*?)\)/.exec(script);
  assert.ok(list, 'secret_keys in make-prod-env.sh');
  const names = list[1].split(/\s+/).filter((w) => /^[A-Z_][A-Z0-9_]*$/.test(w));
  return new Set([...names, 'SMTP_URL', 'ZITADEL_SMTP_PASSWORD', 'BOS_FIRST_ADMIN_PASSWORD']);
}

function renderEnv(runtime) {
  const vars = new Set();
  for (const f of files) {
    for (const m of readFileSync(join(composeDir, f), 'utf8').matchAll(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)/g,
    )) {
      vars.add(m[1]);
    }
  }
  const secrets = secretNames();
  const sentinels = new Map();
  const lines = [];
  for (const name of [...vars, ...secrets]) {
    let value;
    if (secrets.has(name)) {
      value = `sentinel${name.toLowerCase().replaceAll('_', '')}9f3c`;
      sentinels.set(name, value);
    } else if (/^BOS_(RUNTIME|ZITADEL_ENV)_DIR$/.test(name)) value = runtime;
    else if (name === 'BOS_CA_CERT_PATH') value = join(runtime, 'caddy-root.crt');
    else if (/PORT$/.test(name)) value = '8443';
    else if (name === 'BIND_ADDR') value = '127.0.0.1';
    else value = 'x';
    lines.push(`${name}='${value}'`);
  }
  return { text: `${[...new Set(lines)].join('\n')}\n`, sentinels };
}

test(
  'no secret reaches any service command, entrypoint or health check in the prod render',
  { skip: hasDockerCompose ? false : 'docker compose is not installed' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bos-compose-secrets-'));
    try {
      const runtime = join(dir, 'runtime');
      mkdirSync(runtime);
      for (const f of [
        'zitadel.env',
        'zitadel-api.env',
        'zitadel-portal.env',
        'zitadel-workspace.env',
        'caddy-root.crt',
      ]) {
        writeFileSync(join(runtime, f), '');
      }
      const { text, sentinels } = renderEnv(runtime);
      const envFile = join(dir, '.env');
      writeFileSync(envFile, text, { mode: 0o600 });
      const result = spawnSync(
        'docker',
        [
          'compose',
          '--env-file',
          envFile,
          ...files.flatMap((f) => ['-f', join(composeDir, f)]),
          '--profile',
          '*',
          'config',
          '--format',
          'json',
        ],
        { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } },
      );
      assert.equal(result.status, 0, `docker compose config failed: ${result.stderr}`);
      const services = JSON.parse(result.stdout).services;
      assert.ok(services.valkey && services['valkey-oidc'], 'both valkey services render');
      // The sentinel must reach the render somewhere, or the check below would pass vacuously.
      assert.ok(
        result.stdout.includes(sentinels.get('VALKEY_PASSWORD')),
        'VALKEY_PASSWORD is used',
      );
      const leaks = [];
      for (const [name, service] of Object.entries(services)) {
        const exposed = {
          command: service.command,
          entrypoint: service.entrypoint,
          'healthcheck.test': service.healthcheck?.test,
        };
        for (const [field, value] of Object.entries(exposed)) {
          if (value === undefined || value === null) continue;
          const shown = JSON.stringify(value);
          for (const [secret, sentinel] of sentinels) {
            if (shown.includes(sentinel)) leaks.push(`${name} ${field} holds ${secret}`);
          }
        }
      }
      // Valkey reads its password from a secret file: not from its environment, which `docker inspect` shows.
      for (const name of ['valkey', 'valkey-oidc']) {
        const env = JSON.stringify(services[name].environment ?? {});
        if (env.includes(sentinels.get('VALKEY_PASSWORD')))
          leaks.push(`${name} environment holds VALKEY_PASSWORD`);
      }
      assert.deepEqual(leaks, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('first-boot psql receives no role password on argv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-init-argv-'));
  try {
    writeFileSync(join(dir, 'psql'), '#!/bin/sh\nprintf "%s\\n" "$@"\ncat >/dev/null\n', {
      mode: 0o755,
    });
    const env = { PATH: `${dir}:${process.env.PATH}`, POSTGRES_USER: 'postgres' };
    for (const key of [
      'ZITADEL_DB_PASSWORD',
      'BOS_DB_OWNER_PASSWORD',
      'BOS_DB_APP_PASSWORD',
      'BOS_DB_SYSTEM_PASSWORD',
    ]) {
      env[key] = `sentinel-${key}`;
    }
    const result = spawnSync('bash', [join(repo, 'infra/postgres/init-dbs.sh')], {
      encoding: 'utf8',
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--dbname/);
    assert.doesNotMatch(result.stdout, /sentinel-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
