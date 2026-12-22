// Run: node --test tools/policy/edge-modes.test.mjs
// The three edge modes (BOS_EDGE_MODE edge, proxy, standalone) as an operator meets them: a real release bundle built
// from this repository with stand-in digests, an env file from the bundle's own scripts/make-prod-env.sh, and the
// config rendered through the bundle's own scripts/bos-dc.sh. No container starts (`config` only). The edge mode's
// external network `edge` need not exist: `config` does not check it.
// Needs `docker compose`, `git`, `tar` and `gzip` on PATH; skipped without `docker compose`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { ensureCaddyImage } from './caddy-image.mjs';

const repo = join(import.meta.dirname, '..', '..');
const hasDockerCompose =
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;
const skip = hasDockerCompose ? false : 'docker compose is not installed';

const DIGESTS = Object.fromEntries(
  ['api', 'workspace', 'portal', 'docs', 'postgres', 'zitadel-login', 'seed-zitadel', 'caddy'].map(
    (n, i) => [n, `sha256:${'abcdef12'[i].repeat(64)}`],
  ),
);
// The bundle pins caddy to a release ref with a made-up digest, which cannot be pulled. `caddy adapt` runs the image
// compose.yaml builds instead: the same infra/caddy/Dockerfile the release ships.
const LOCAL_CADDY_IMAGE = /^\s*image:\s*(bos\/caddy:\S+)\s*$/m.exec(
  readFileSync(join(repo, 'infra/compose/compose.yaml'), 'utf8'),
)?.[1];
const APP_SERVICES = ['api', 'worker', 'workspace', 'portal'];
const CA_TARGET = '/certs/caddy-root.crt';
const ACME_EMAIL = 'ops@example.com';

let dir;
let bundle;

before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'bos-edge-modes-'));
  const digests = join(dir, 'digests.json');
  writeFileSync(digests, JSON.stringify(DIGESTS));
  const out = join(dir, 'out');
  const r = spawnSync(
    process.execPath,
    [
      join(repo, 'tools/release/build-bundle.mjs'),
      '--tag',
      'v0.0.1',
      '--digests',
      digests,
      '--out',
      out,
      '--prev-tag',
      'none',
      '--repo-root',
      repo,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, `build-bundle failed:\n${r.stdout}\n${r.stderr}`);
  bundle = join(out, 'bos-release-v0.0.1');
  writeFileSync(
    join(dir, 'smtp-url'),
    'smtp://mailer:pa%40ss@smtp.example.com:587?requireTLS=true\n',
  );
});

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// A fresh env file for one mode, made by the bundle's own make-prod-env.sh. Its runtime dir is outside the bundle.
function makeEnv(name, modeArgs) {
  const out = join(dir, `${name}.env`);
  const r = spawnSync(
    'bash',
    [
      join(bundle, 'scripts/make-prod-env.sh'),
      '--out',
      out,
      '--runtime-dir',
      join(dir, `runtime-${name}`),
      '--smtp-url-file',
      join(dir, 'smtp-url'),
      '--no-zitadel-smtp',
      ...modeArgs,
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: join(dir, 'home'), XDG_STATE_HOME: join(dir, 'state') },
    },
  );
  assert.equal(r.status, 0, `make-prod-env.sh failed:\n${r.stderr}`);
  return out;
}

// The bundle's bos-dc.sh, from an unrelated working directory, with a scrubbed environment.
function bosDc(envFile, ...args) {
  const cwd = join(dir, 'elsewhere');
  mkdirSync(cwd, { recursive: true });
  return spawnSync('bash', [join(bundle, 'scripts/bos-dc.sh'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, BOS_ENV_FILE: envFile },
  });
}

function render(envFile) {
  const r = bosDc(envFile, '--profile', 'core', '--profile', 'app', 'config', '--format', 'json');
  // The rendered config holds every secret: never put it in a message.
  assert.equal(r.status, 0, 'bos-dc.sh config failed');
  return JSON.parse(r.stdout);
}

const portsOf = (service) =>
  (service.ports ?? []).map((p) => `${p.host_ip ?? ''}:${p.published}->${p.target}/${p.protocol}`);
const caMounts = (service) =>
  (service.volumes ?? []).filter(
    (v) => v.target === CA_TARGET || /caddy-root\.crt$/.test(v.source ?? ''),
  );

const MODES = {
  edge: {
    args: ['--mode', 'edge'],
    ports: [],
    tls: 'internal',
    trusted: '172.30.0.2/32',
    ca: true,
  },
  proxy: {
    args: ['--mode', 'proxy'],
    ports: ['127.0.0.1:8443->443/tcp'],
    tls: 'internal',
    trusted: '172.30.10.1/32',
    ca: true,
  },
  standalone: {
    args: ['--mode', 'standalone', '--acme-email', ACME_EMAIL],
    ports: ['0.0.0.0:443->443/tcp', '0.0.0.0:80->80/tcp'],
    tls: ACME_EMAIL,
    // A default env file holds CADDY_TRUSTED_PROXIES='172.30.10.1/32'; standalone must not bring that gateway back.
    trusted: '',
    ca: false,
  },
};

for (const [mode, want] of Object.entries(MODES)) {
  test(
    `${mode}: caddy's ports, TLS and trusted proxies, and the app services' CA`,
    { skip },
    () => {
      const envFile = makeEnv(mode, want.args);
      // Every mode starts from the default CADDY_TRUSTED_PROXIES; standalone must ignore it.
      assert.match(readFileSync(envFile, 'utf8'), /^CADDY_TRUSTED_PROXIES='172\.30\.10\.1\/32'$/m);
      const config = render(envFile);
      const caddy = config.services.caddy;
      assert.deepEqual(portsOf(caddy).sort(), [...want.ports].sort());
      assert.equal(caddy.environment.CADDY_TLS, want.tls);
      assert.equal(caddy.environment.CADDY_TRUSTED_PROXIES, want.trusted);
      assert.equal(
        Object.values(config.networks ?? {}).some((n) => n.external === true && n.name === 'edge'),
        mode === 'edge',
        'only edge mode joins the external network edge',
      );
      for (const name of APP_SERVICES) {
        const service = config.services[name];
        assert.ok(service, `${name} is rendered`);
        if (want.ca) {
          assert.equal(caMounts(service).length, 1, `${name} mounts the edge CA`);
          assert.equal(service.environment.NODE_EXTRA_CA_CERTS, CA_TARGET, name);
        } else {
          assert.deepEqual(caMounts(service), [], `${name} mounts no CA`);
          assert.ok(!service.environment.NODE_EXTRA_CA_CERTS, `${name} NODE_EXTRA_CA_CERTS is set`);
          assert.equal(
            JSON.stringify(service).includes('/certs/'),
            false,
            `${name} refers to /certs/`,
          );
        }
      }
      for (const name of ['api', 'worker']) {
        const files = (config.services[name].volumes ?? []).filter(
          (v) => v.type === 'volume' && v.source === 'files' && v.target === '/var/lib/bos/files',
        );
        assert.equal(files.length, 1, `${name} mounts the files volume`);
      }
    },
  );
}

test(
  'an env file without BOS_EDGE_MODE (made before the key existed) renders exactly as edge',
  { skip },
  () => {
    const edgeFile = makeEnv('legacy-edge', ['--mode', 'edge']);
    const text = readFileSync(edgeFile, 'utf8');
    assert.match(text, /^BOS_EDGE_MODE=edge$/m);
    const legacyFile = join(dir, 'legacy.env');
    writeFileSync(legacyFile, text.replace(/^BOS_EDGE_MODE=.*\n/m, ''), { mode: 0o600 });
    chmodSync(legacyFile, 0o600);
    assert.equal(
      isDeepStrictEqual(render(legacyFile), render(edgeFile)),
      true,
      'the render without BOS_EDGE_MODE differs from edge mode',
    );
  },
);

test('an invalid BOS_EDGE_MODE makes bos-dc.sh exit 2 before compose runs', { skip }, () => {
  const base = readFileSync(makeEnv('invalid', ['--mode', 'proxy']), 'utf8');
  for (const value of ['vps', '', 'edge proxy']) {
    const envFile = join(dir, 'invalid-mode.env');
    writeFileSync(envFile, base.replace(/^BOS_EDGE_MODE=.*$/m, `BOS_EDGE_MODE=${value}`), {
      mode: 0o600,
    });
    chmodSync(envFile, 0o600);
    const r = bosDc(envFile, '--profile', 'core', 'config', '--format', 'json');
    assert.equal(r.status, 2, JSON.stringify(value));
    assert.equal(r.stdout.length, 0, 'nothing rendered');
    assert.match(r.stderr, /BOS_EDGE_MODE in the env file must be edge, proxy or standalone/);
  }
});

// The rendered Caddy settings, parsed by the real Caddy binary of the built image (`caddy adapt`, no network): the
// compose render alone cannot show that `tls <email>` means ACME or that an empty trusted list trusts nobody.
function adapt(caddy) {
  assert.ok(LOCAL_CADDY_IMAGE, 'the bos/caddy image in infra/compose/compose.yaml');
  ensureCaddyImage(LOCAL_CADDY_IMAGE);
  const binds = (caddy.volumes ?? [])
    .filter((v) => v.type === 'bind')
    .flatMap((v) => ['-v', `${v.source}:${v.target}:ro`]);
  const env = Object.entries(caddy.environment ?? {}).flatMap(([k, v]) => [
    '-e',
    `${k}=${v ?? ''}`,
  ]);
  const r = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      ...env,
      ...binds,
      LOCAL_CADDY_IMAGE,
      'caddy',
      'adapt',
      '--config',
      '/etc/caddy/Caddyfile',
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  assert.equal(r.status, 0, `caddy adapt failed:\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

test(
  'caddy adapt reads each mode as intended: trusted proxies and the certificate issuer',
  { skip },
  () => {
    for (const [mode, want] of Object.entries(MODES)) {
      const caddy = render(makeEnv(`adapt-${mode}`, want.args)).services.caddy;
      const config = adapt(caddy);
      const servers = Object.values(config.apps.http.servers);
      assert.ok(servers.length > 0, mode);
      for (const server of servers) {
        assert.equal(server.trusted_proxies?.source, 'static', mode);
        assert.deepEqual(
          server.trusted_proxies?.ranges ?? [],
          want.trusted ? [want.trusted] : [],
          mode,
        );
      }
      const issuers = (config.apps.tls?.automation?.policies ?? []).flatMap((p) => p.issuers ?? []);
      if (want.tls === 'internal') {
        assert.ok(issuers.length > 0, mode);
        assert.ok(
          issuers.every((i) => i.module === 'internal'),
          `${mode}: only the internal issuer`,
        );
      } else {
        const acme = issuers.filter((i) => i.module === 'acme');
        assert.ok(acme.length > 0, `${mode}: an ACME issuer`);
        assert.ok(
          acme.every((i) => i.email === want.tls),
          `${mode}: every ACME issuer has the email`,
        );
        const subjects = config.apps.tls.automation.policies.flatMap((p) => p.subjects ?? []);
        for (const host of [
          'ENTRY_HOST',
          'AUTH_HOST',
          'APP_HOST',
          'API_HOST',
          'PORTAL_HOST',
          'MAIL_HOST',
        ]) {
          assert.ok(subjects.includes(caddy.environment[host]), `${mode}: certificate for ${host}`);
        }
      }
    }
  },
);

test('E5 the built Caddy image reads the rate_limit zones in every edge mode', { skip }, () => {
  for (const [mode, want] of Object.entries(MODES)) {
    const config = adapt(render(makeEnv(`ratelimit-${mode}`, want.args)).services.caddy);
    const json = JSON.stringify(config);
    assert.ok(json.includes('"handler":"rate_limit"'), `${mode}: a rate_limit handler`);
    for (const zone of ['auth_login', 'app_logo', 'portal_logo', 'api_hooks', 'api_public']) {
      assert.ok(json.includes(`"${zone}":{`), `${mode}: the ${zone} zone`);
    }
  }
});
