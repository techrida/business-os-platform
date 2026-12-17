// Run: node --test infra/scripts/dev-scripts.test.mjs
// Tests build-devtools.sh, run-dev.sh, build-prod.sh, and lib.sh in isolated temp directories with stubbed CLIs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const COPY_SCRIPTS = ['lib.sh', 'build-devtools.sh', 'run-dev.sh', 'build-prod.sh'];

function makeStubRepo(subdir = '') {
  const root = mkdtempSync(join(tmpdir(), 'bos-dev-scripts-'));
  const dir = subdir ? join(root, subdir) : root;
  if (subdir) mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'bin');
  const log = join(dir, 'calls.log');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(dir, 'infra', 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'infra', 'compose'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'workspace', 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'workspace', '.next'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'portal', '.next'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'api', 'dist'), { recursive: true });

  for (const name of COPY_SCRIPTS) {
    const src = join(SCRIPTS_DIR, name);
    const dst = join(dir, 'infra', 'scripts', name);
    copyFileSync(src, dst);
    chmodSync(dst, 0o755);
  }

  // Minimal stub scripts and compose files expected by build-devtools / run-dev / build-prod.
  writeFileSync(join(dir, 'infra', 'scripts', 'env.sh'), 'true\n', { mode: 0o644 });
  for (const helper of [
    'make-dev-env.sh',
    'export-dev-ca.sh',
    'migrate-dev.sh',
    'check-core.sh',
    'app-up.sh',
  ]) {
    writeFileSync(
      join(dir, 'infra', 'scripts', helper),
      `#!/usr/bin/env bash\necho "${helper} $*" >> '${log}'\n`,
      { mode: 0o755 },
    );
  }
  writeFileSync(
    join(dir, 'infra', 'scripts', 'check-image-pins.mjs'),
    `import { appendFileSync } from 'node:fs';\nappendFileSync('${log}', 'check-image-pins\\n');\n`,
  );
  writeFileSync(
    join(dir, 'apps', 'workspace', 'scripts', 'check-no-dev-routes.mjs'),
    `import { appendFileSync } from 'node:fs';\nappendFileSync('${log}', 'check-no-dev-routes ' + process.argv.slice(2).join(' ') + '\\n');\n`,
  );
  writeFileSync(
    join(dir, 'infra', 'compose', 'compose.yaml'),
    'services:\n  caddy:\n    image: bos/caddy:2.11-rl-test\n',
  );
  writeFileSync(join(dir, 'infra', 'compose', 'compose.dev.yaml'), 'services: {}\n');

  // Seed fake .env and .dev files for run-dev tests.
  writeFileSync(
    join(dir, '.env'),
    [
      'PORTAL_SESSION_ENC_KEY=portal-secret-key',
      'PORTAL_SESSION_ENC_KEY_ID=p1',
      'PORTAL_HOST=portal.localhost',
      'NODE_EXTRA_CA_CERTS=.dev/caddy-root.crt',
      'BOS_DEV_PERSONAS_FILE=.dev/personas.json',
      'FILES_ROOT=./.dev/files',
    ].join('\n') + '\n',
  );
  mkdirSync(join(dir, '.dev'), { recursive: true });
  writeFileSync(join(dir, '.dev', 'caddy-root.crt'), 'CA\n');
  writeFileSync(join(dir, '.dev', 'personas.json'), '[]\n');
  writeFileSync(join(dir, '.dev', 'zitadel.env'), 'OIDC_ISSUER=https://auth.localhost\n');
  writeFileSync(join(dir, '.dev', 'zitadel-api.env'), 'ZITADEL_PROVISIONER_TOKEN=api-tok\n');
  writeFileSync(join(dir, '.dev', 'zitadel-workspace.env'), 'OIDC_CLIENT_SECRET=ws-sec\n');
  writeFileSync(join(dir, '.dev', 'zitadel-portal.env'), 'OIDC_CLIENT_SECRET=portal-sec\n');
  writeFileSync(join(dir, 'apps', 'api', 'dist', 'main.js'), '// api\n');
  writeFileSync(join(dir, 'apps', 'api', 'dist', 'worker.js'), '// worker\n');
  writeFileSync(join(dir, 'apps', 'workspace', '.next', 'BUILD_ID'), 'ws\n');
  writeFileSync(join(dir, 'apps', 'portal', '.next', 'BUILD_ID'), 'pt\n');

  // Stub CLIs: pnpm, docker, curl, jq, openssl.
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/usr/bin/env bash
echo "pnpm BOS_BUILD_PROFILE=\${BOS_BUILD_PROFILE:-} NODE_EXTRA_CA_CERTS=\${NODE_EXTRA_CA_CERTS:-} BOS_DEV_PERSONAS_FILE=\${BOS_DEV_PERSONAS_FILE:-} FILES_ROOT=\${FILES_ROOT:-} SESSION_ENC_KEY=\${SESSION_ENC_KEY:-} OIDC_REDIRECT_URI=\${OIDC_REDIRECT_URI:-} -- $*" >> '${log}'
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
echo "docker $*" >> '${log}'
if [[ "$1" == "info" ]]; then exit 0; fi
if [[ "$1" == "create" ]]; then echo "tmp-cid"; exit 0; fi
if [[ "$1" == "cp" ]]; then mkdir -p "$3"; exit 0; fi
if [[ "$1" == "ps" ]]; then
  if [[ "$*" == *"service=caddy"* ]]; then echo "caddy-cid"; fi
  exit 0
fi
if [[ "$1" == "compose" && "$*" == *"ps -q caddy"* ]]; then
  echo "caddy-cid"
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );
  for (const noop of ['curl', 'jq', 'openssl']) {
    writeFileSync(join(bin, noop), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  }

  return { root, dir, bin, log };
}

test('help and invalid option handling on all three scripts', () => {
  for (const name of ['build-devtools.sh', 'run-dev.sh', 'build-prod.sh']) {
    const help = spawnSync('bash', [join(SCRIPTS_DIR, name), '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0, `${name} --help failed: ${help.stderr}`);
    assert.match(help.stdout, /Usage:/);

    const bad = spawnSync('bash', [join(SCRIPTS_DIR, name), '--definitely-invalid'], {
      encoding: 'utf8',
    });
    assert.equal(bad.status, 2, `${name} bad option should exit 2`);
  }
});

test('run-dev.sh launches workspace and portal without `--` and uses absolute .dev paths', () => {
  const { dir, bin, log } = makeStubRepo();
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const ws = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), 'workspace'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(ws.status, 0, ws.stderr);

    const pt = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), 'portal'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(pt.status, 0, pt.stderr);

    const ptCompiled = spawnSync(
      'bash',
      [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'portal'],
      { cwd: dir, env, encoding: 'utf8' },
    );
    assert.equal(ptCompiled.status, 0, ptCompiled.stderr);

    const lines = readFileSync(log, 'utf8').trim().split('\n');
    const wsLine = lines.find((l) => l.includes('--filter @bos/workspace dev'));
    assert.ok(wsLine, 'workspace dev logged');
    assert.match(wsLine, /-- --filter @bos\/workspace dev -H 0\.0\.0\.0$/);
    assert.ok(!wsLine.includes('dev -- -H'), 'workspace command must not pass -- to next dev');
    assert.ok(wsLine.includes(`NODE_EXTRA_CA_CERTS=${dir}/.dev/caddy-root.crt`));
    assert.ok(wsLine.includes(`BOS_DEV_PERSONAS_FILE=${dir}/.dev/personas.json`));
    assert.ok(wsLine.includes(`FILES_ROOT=${dir}/.dev/files`));

    const ptLine = lines.find((l) => l.includes('--filter @bos/portal dev'));
    assert.ok(ptLine, 'portal dev logged');
    assert.match(ptLine, /-- --filter @bos\/portal dev -H 0\.0\.0\.0$/);
    assert.ok(ptLine.includes('SESSION_ENC_KEY=portal-secret-key'));
    assert.ok(ptLine.includes('OIDC_REDIRECT_URI=https://portal.localhost/auth/callback'));

    const ptCompLine = lines.find((l) => l.includes('--filter @bos/portal start'));
    assert.ok(ptCompLine, 'portal compiled start logged');
    assert.match(ptCompLine, /start -p 3002 -H 0\.0\.0\.0$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build-devtools.sh --yes runs devtools build, migrations, seed, and core check', () => {
  const { dir, bin, log } = makeStubRepo();
  try {
    const r = spawnSync('bash', [join(dir, 'infra/scripts/build-devtools.sh'), '--yes'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const out = readFileSync(log, 'utf8');
    assert.match(out, /make-dev-env\.sh/);
    assert.match(out, /pnpm .* -- install --frozen-lockfile/);
    assert.match(out, /pnpm BOS_BUILD_PROFILE=dev .* -- -r --if-present run build/);
    assert.match(out, /check-no-dev-routes --profile dev/);
    assert.match(out, /export-dev-ca\.sh/);
    assert.match(out, /migrate-dev\.sh/);
    assert.match(out, /docker compose .* --profile tools run --rm seed-zitadel/);
    assert.match(out, /check-core\.sh/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build-prod.sh --yes builds production artifacts, checks pins and routes, and builds images', () => {
  const { dir, bin, log } = makeStubRepo();
  try {
    const r = spawnSync(
      'bash',
      [join(dir, 'infra/scripts/build-prod.sh'), '--yes', '--tag', 'v9.9.9'],
      {
        cwd: dir,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const out = readFileSync(log, 'utf8');
    assert.match(out, /pnpm BOS_BUILD_PROFILE=production .* -- -r --if-present run build/);
    assert.match(out, /check-no-dev-routes .*apps\/workspace\/\.next/);
    assert.match(out, /check-no-dev-routes .*apps\/portal\/\.next/);
    assert.match(out, /check-image-pins/);
    assert.match(out, /docker build -f .*apps\/api\/Dockerfile -t bos\/api:v9\.9\.9/);
    assert.match(
      out,
      /docker build --build-arg BOS_BUILD_PROFILE=production -f .*apps\/workspace\/Dockerfile -t bos\/workspace:v9\.9\.9/,
    );
    assert.match(
      out,
      /docker build --build-arg BOS_BUILD_PROFILE=production -f .*apps\/portal\/Dockerfile -t bos\/portal:v9\.9\.9/,
    );
    assert.match(out, /docker build -f .*infra\/caddy\/Dockerfile -t bos\/caddy:2\.11-rl-test/);
    assert.match(out, /docker create bos\/workspace:v9\.9\.9/);
    assert.match(out, /docker create bos\/portal:v9\.9\.9/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run-dev.sh stop and status work cleanly when no pids exist', () => {
  const { dir, bin } = makeStubRepo();
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const stop = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), 'stop'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /No background host dev processes/);

    const status = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), 'status'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /https:\/\/app\.localhost\/dev\/personas/);
    assert.equal(existsSync(join(dir, '.dev', 'pids')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lib.sh bos_load_service_env isolates zitadel-api.env to api and worker only', () => {
  const { dir } = makeStubRepo();
  try {
    const check = (svc) =>
      spawnSync(
        'bash',
        [
          '-c',
          `source '${dir}/infra/scripts/lib.sh' && bos_load_service_env '${dir}' '${svc}' off && printf 'TOK=%s|SEC=%s|SCAN=%s' "\${ZITADEL_PROVISIONER_TOKEN:-}" "\${OIDC_CLIENT_SECRET:-}" "\${DOCUMENTS_SCAN_MODE:-}"`,
        ],
        { encoding: 'utf8' },
      );

    assert.equal(check('api').stdout, 'TOK=api-tok|SEC=|SCAN=off');
    assert.equal(check('worker').stdout, 'TOK=api-tok|SEC=|SCAN=off');
    assert.equal(check('workspace').stdout, 'TOK=|SEC=ws-sec|SCAN=off');
    assert.equal(check('portal').stdout, 'TOK=|SEC=portal-sec|SCAN=off');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run-dev.sh handles a repository path with spaces for compiled services', () => {
  const { root, dir, bin } = makeStubRepo('repo with spaces');
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const api = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'api'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(api.status, 0, api.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh forwards --with-clamav to build-devtools.sh only when WITH_CLAMAV=1', () => {
  const { dir, bin, log } = makeStubRepo();
  try {
    rmSync(join(dir, '.env'));
    writeFileSync(
      join(dir, 'infra', 'scripts', 'build-devtools.sh'),
      `#!/usr/bin/env bash\necho "build-devtools.sh $*" >> '${log}'\n`,
      { mode: 0o755 },
    );
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };

    const withoutClam = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '-y', 'api'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(withoutClam.status, 0, withoutClam.stderr);

    const withClam = spawnSync(
      'bash',
      [join(dir, 'infra/scripts/run-dev.sh'), '-y', '--with-clamav', 'api'],
      {
        cwd: dir,
        env,
        encoding: 'utf8',
      },
    );
    assert.equal(withClam.status, 0, withClam.stderr);

    const lines = readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('build-devtools.sh '));
    assert.equal(lines.length, 2);
    assert.doesNotMatch(lines[0], /--with-clamav/);
    assert.match(lines[0], /--project bos/);
    assert.match(lines[1], /--with-clamav/);
    assert.match(lines[1], /--project bos/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
