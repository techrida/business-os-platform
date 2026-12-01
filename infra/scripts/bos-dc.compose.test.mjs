// Run: node --test infra/scripts/bos-dc.compose.test.mjs
// Render the actual production stack through the same wrapper the release ships (no containers started).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const repo = join(import.meta.dirname, '..', '..');
const files = ['compose.yaml', 'compose.prod.yaml', 'compose.edge.yaml'];
const hasDockerCompose =
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

test(
  'release wrapper renders production without clamav when BOS_CLAMAV=off',
  { skip: hasDockerCompose ? false : 'docker compose is not installed' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bos-dc-compose-'));
    try {
      const composeDir = join(dir, 'compose');
      const runtime = join(dir, 'runtime');
      const script = join(dir, 'scripts', 'bos-dc.sh');
      for (const path of [composeDir, runtime, join(dir, 'scripts')]) mkdirSync(path);
      copyFileSync(join(repo, 'infra/scripts/bos-dc.sh'), script);
      const vars = new Map();
      for (const f of files) {
        const original = join(repo, 'infra/compose', f);
        copyFileSync(original, join(composeDir, f));
        for (const m of readFileSync(original, 'utf8').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)/g)) {
          vars.set(m[1], 'x');
        }
      }
      writeFileSync(join(composeDir, 'compose.release.yaml'), 'services: {}\n');
      for (const name of ['BOS_RUNTIME_DIR', 'BOS_ZITADEL_ENV_DIR']) vars.set(name, runtime);
      vars.set('BOS_CA_CERT_PATH', join(runtime, 'caddy-root.crt'));
      for (const name of vars.keys()) if (name.endsWith('PORT')) vars.set(name, '8443');
      vars.set('BIND_ADDR', '127.0.0.1');
      vars.delete('DOCUMENTS_SCAN_MODE');
      vars.set('BOS_CLAMAV', 'off');
      vars.set('COMPOSE_PROFILES', 'files');
      const envFile = join(dir, 'bos.env');
      writeFileSync(envFile, [...vars].map(([k, v]) => k + "='" + v + "'").join('\n') + '\n', {
        mode: 0o600,
      });
      const render = (...args) => {
        const r = spawnSync('bash', [script, ...args], {
          cwd: dir,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: process.env.HOME, BOS_ENV_FILE: envFile },
        });
        assert.equal(r.status, 0, r.stderr);
        return JSON.parse(r.stdout).services;
      };
      const services = render(
        '--profile',
        'core',
        '--profile',
        'app',
        '--profile',
        'files',
        'config',
        '--format',
        'json',
      );
      assert.ok(!services.clamav, 'clamav must not render');
      for (const [name, service] of Object.entries(services)) {
        assert.ok(!service.depends_on?.clamav, name + ' must not depend on clamav');
      }
      for (const name of ['api', 'worker']) {
        assert.equal(services[name].environment.DOCUMENTS_SCAN_MODE, 'off', name);
      }
      // Explicit targets activate their own profile even when that profile is not selected.
      assert.ok(render('config', '--format', 'json', 'clamav').clamav);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
