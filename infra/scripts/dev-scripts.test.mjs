// Run: node --test infra/scripts/dev-scripts.test.mjs
// Tests build-devtools.sh, run-dev.sh, build-prod.sh, and lib.sh in isolated temp directories with stubbed CLIs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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
import { createServer } from 'node:net';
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
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'workspace', 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'workspace', '.next'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'workspace', '.next-devtools'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'portal', '.next'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'portal', '.next-devtools'), { recursive: true });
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
    join(dir, 'infra', 'scripts', 'dev-login-client.mjs'),
    `import { appendFileSync, writeFileSync } from 'node:fs';\nwriteFileSync(process.env.BOS_DEV_LOGIN_CLIENT_TOKEN_FILE, 'stub-pat\\n', { flag: 'wx', mode: 0o600 });\nappendFileSync('${log}', 'dev-login-client ' + process.env.NODE_ENV + ' ' + process.env.BOS_DEV_LOGIN_CLIENT_TOKEN_FILE + '\\n');\n`,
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
  writeFileSync(join(dir, 'apps', 'workspace', '.next-devtools', 'BUILD_ID'), 'ws-dev\n');
  writeFileSync(join(dir, 'apps', 'portal', '.next', 'BUILD_ID'), 'pt\n');
  writeFileSync(join(dir, 'apps', 'portal', '.next-devtools', 'BUILD_ID'), 'pt-dev\n');

  // Stub CLIs: pnpm, docker, curl, jq, openssl.
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/usr/bin/env bash
if [[ "$1" == "-v" || "$1" == "--version" ]]; then
  echo "\${STUB_PNPM_VERSION:-11.29.0}"
  exit 0
fi
echo "pnpm BOS_BUILD_PROFILE=\${BOS_BUILD_PROFILE:-} VERIFY_DEPS=\${pnpm_config_verify_deps_before_run:-} NODE_EXTRA_CA_CERTS=\${NODE_EXTRA_CA_CERTS:-} BOS_DEV_PERSONAS_FILE=\${BOS_DEV_PERSONAS_FILE:-} FILES_ROOT=\${FILES_ROOT:-} SESSION_ENC_KEY=\${SESSION_ENC_KEY:-} OIDC_REDIRECT_URI=\${OIDC_REDIRECT_URI:-} -- $*" >> '${log}'
if [[ "\${STUB_PNPM_SLEEP:-0}" != "0" ]]; then
  exec sleep "\${STUB_PNPM_SLEEP}"
fi
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
echo "docker $*" >> '${log}'
if [[ "$1" == "info" ]]; then exit 0; fi
if [[ "$1" == "create" ]]; then echo "tmp-cid"; exit 0; fi
if [[ "$1" == "cp" ]]; then
  if [[ "$2" == *":/zitadel/admin/admin.pat" ]]; then
    echo "stub-admin-pat" > "$3"
    exit 0
  fi
  mkdir -p "$3"
  exit 0
fi
if [[ "$1" == "image" && "$2" == "inspect" ]]; then
  if [[ -n "\${STUB_EXISTING_IMAGES:-}" && " \${STUB_EXISTING_IMAGES} " == *" $3 "* ]]; then
    exit 0
  fi
  if [[ "\${STUB_EXISTING_IMAGES+set}" == "set" ]]; then
    exit 1
  fi
  exit 0
fi
if [[ "$1" == "ps" ]]; then
  if [[ "\${STUB_DOCKER_PS+set}" == "set" ]]; then
    printf '%s\\n' "\${STUB_DOCKER_PS}"
    exit 0
  fi
  if [[ "$*" == *"service=caddy"* ]]; then echo "caddy-cid"; fi
  exit 0
fi
if [[ "$1" == "exec" && "\${STUB_DOCKER_EXEC_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "$1" == "compose" && "$*" == *"ps -q zitadel-api"* ]]; then
  echo "zitadel-api-cid"
  exit 0
fi
if [[ "$1" == "compose" && "$*" == *"ps --status running --services"* ]]; then
  if [[ "\${STUB_RUNNING_CORE+set}" == "set" ]]; then
    printf '%s\\n' \${STUB_RUNNING_CORE}
  else
    printf '%s\\n' postgres backup-scheduler valkey zitadel-api zitadel-login caddy mailpit
  fi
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

    const ptCompLine = lines.find((l) => l.includes('--filter @bos/portal start:devtools'));
    assert.ok(ptCompLine, 'portal compiled start:devtools logged');
    assert.match(ptCompLine, /start:devtools -p 3002 -H 0\.0\.0\.0$/);
    assert.ok(!lines.some((l) => l.includes('--force-recreate')), 'must not force-recreate caddy');
    assert.ok(
      lines.some((l) => l.includes('up -d --no-deps --wait --wait-timeout 60 caddy')),
      'must ensure caddy with --wait',
    );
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
    assert.match(
      out,
      /pnpm BOS_BUILD_PROFILE=dev VERIFY_DEPS=false .* -- -r --if-present run build/,
    );
    assert.match(out, /check-no-dev-routes --profile dev/);
    assert.match(out, /export-dev-ca\.sh/);
    assert.match(out, /migrate-dev\.sh/);
    assert.match(out, /docker compose .* --profile tools run --rm seed-zitadel/);
    assert.match(out, /dev-login-client development /);
    assert.match(out, /check-core\.sh/);
    assert.ok(!out.includes('--force-recreate'), 'build-devtools must not force-recreate caddy');
    assert.equal(existsSync(join(dir, '.dev', 'login-client.pat')), true);

    // Re-running when .dev/login-client.pat already exists must skip dev-login-client.mjs (wx flag).
    const r2 = spawnSync('bash', [join(dir, 'infra/scripts/build-devtools.sh'), '--yes'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(r2.status, 0, `${r2.stdout}\n${r2.stderr}`);
    const loginClientCalls = readFileSync(log, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('dev-login-client '));
    assert.equal(loginClientCalls.length, 1, 'dev-login-client must not re-run once pat exists');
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

    assert.equal(check('api').stdout, 'TOK=api-tok|SEC=ws-sec|SCAN=off');
    assert.equal(check('worker').stdout, 'TOK=api-tok|SEC=|SCAN=off');
    assert.equal(check('workspace').stdout, 'TOK=|SEC=ws-sec|SCAN=off');
    assert.equal(check('portal').stdout, 'TOK=|SEC=portal-sec|SCAN=off');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run-dev.sh handles a repository path with spaces for compiled services', () => {
  const { root, dir, bin, log } = makeStubRepo('repo with spaces');
  try {
    writeFileSync(
      join(dir, 'apps', 'api', 'dist', 'main.js'),
      `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, 'api-ran ' + process.argv[1] + '\\n');\n`,
    );
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const api = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'api'], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(api.status, 0, api.stderr);
    const out = readFileSync(log, 'utf8');
    assert.ok(out.includes(`api-ran ${join(dir, 'apps/api/dist/main.js')}`));
    assert.ok(!out.includes('run build'), 'must not rebuild when compiled artifacts exist');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh auto-setup only forwards --with-clamav when requested', () => {
  for (const withClamav of [false, true]) {
    const { root, dir, bin, log } = makeStubRepo();
    try {
      rmSync(join(dir, '.env'));
      writeFileSync(
        join(dir, 'infra', 'scripts', 'build-devtools.sh'),
        `#!/usr/bin/env bash\necho "build-devtools $*" >> '${log}'\n`,
        { mode: 0o755 },
      );
      const args = [join(dir, 'infra/scripts/run-dev.sh'), '--yes', '--project', 'demo'];
      if (withClamav) args.push('--with-clamav');
      const r = spawnSync('bash', args, {
        cwd: dir,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, r.stderr);
      const line = readFileSync(log, 'utf8').trim().split('\n').at(-1);
      assert.equal(
        line,
        withClamav
          ? 'build-devtools --project demo --with-clamav'
          : 'build-devtools --project demo',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('run-dev.sh starts core stack when caddy is running but another core service is stopped', () => {
  const { root, dir, bin, log } = makeStubRepo();
  try {
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'api'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_RUNNING_CORE: 'caddy' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(log, 'utf8');
    assert.match(out, /docker compose .* --profile core up -d --wait --wait-timeout 300/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh validates logs service name and incompatible single-service flags', () => {
  const { root, dir, bin } = makeStubRepo();
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    for (const badArgs of [
      ['logs', 'stop'],
      ['--bg', 'api'],
      ['--docker', 'api'],
    ]) {
      const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), ...badArgs], {
        cwd: dir,
        env,
        encoding: 'utf8',
      });
      assert.equal(r.status, 2, `expected exit 2 for ${badArgs.join(' ')}, got ${r.status}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh --compiled single service builds only that package when missing', () => {
  const { root, dir, bin, log } = makeStubRepo();
  try {
    rmSync(join(dir, 'apps', 'api', 'dist', 'main.js'));
    rmSync(join(dir, 'apps', 'workspace', '.next-devtools', 'BUILD_ID'));
    writeFileSync(
      join(bin, 'pnpm'),
      `#!/usr/bin/env bash
if [[ "$1" == "-v" || "$1" == "--version" ]]; then echo "11.29.0"; exit 0; fi
echo "pnpm $*" >> '${log}'
echo '// api' > '${dir}/apps/api/dist/main.js'
`,
      { mode: 0o755 },
    );
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'api'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(log, 'utf8');
    assert.ok(out.includes('pnpm --filter @bos/api... build'));
    assert.ok(!out.includes('-r --if-present run build'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh stop --stack works without .env and stop only kills this repo PIDs', async () => {
  const { root, dir, bin, log } = makeStubRepo();
  const foreign = spawn('sleep', ['30'], { cwd: tmpdir(), detached: true, stdio: 'ignore' });
  const owned = spawn('sleep', ['30'], {
    cwd: dir,
    detached: true,
    env: { ...process.env, BOS_DEV_REPO_ROOT: dir },
    stdio: 'ignore',
  });
  const ownedExited = new Promise((resolve) => owned.once('exit', () => resolve(true)));
  try {
    rmSync(join(dir, '.env'));
    const pidDir = join(dir, '.dev', 'pids');
    mkdirSync(pidDir, { recursive: true });
    writeFileSync(join(pidDir, 'api.pid'), `${foreign.pid}\n`);
    writeFileSync(join(pidDir, 'worker.pid'), `${owned.pid}\n`);
    writeFileSync(join(pidDir, 'workspace.pid'), '0\n');
    writeFileSync(join(pidDir, 'portal.pid'), 'not-a-pid\n');

    const r = spawnSync(
      'bash',
      [join(dir, 'infra/scripts/run-dev.sh'), 'stop', '--stack', '--project', 'demo'],
      { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Skipping stale pid file for api/);
    assert.doesNotThrow(() => process.kill(foreign.pid, 0), 'foreign process must survive');
    const stopped = await Promise.race([
      ownedExited,
      new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
    ]);
    assert.equal(stopped, true, 'owned process must be stopped');
    assert.equal(existsSync(join(pidDir, 'api.pid')), false);
    assert.equal(existsSync(join(pidDir, 'worker.pid')), false);
    assert.match(readFileSync(log, 'utf8'), /docker compose -p demo down --remove-orphans/);
  } finally {
    try {
      process.kill(foreign.pid, 'SIGKILL');
    } catch {
      // already exited
    }
    try {
      process.kill(-owned.pid, 'SIGKILL');
    } catch {
      // already exited
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh --docker stops host bg pids and builds only missing images', async () => {
  const { root, dir, bin, log } = makeStubRepo();
  const owned = spawn('sleep', ['30'], {
    cwd: dir,
    detached: true,
    env: { ...process.env, BOS_DEV_REPO_ROOT: dir },
    stdio: 'ignore',
  });
  const ownedExited = new Promise((resolve) => owned.once('exit', () => resolve(true)));
  try {
    mkdirSync(join(dir, '.dev', 'pids'), { recursive: true });
    writeFileSync(join(dir, '.dev', 'pids', 'worker.pid'), `${owned.pid}\n`);
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--docker'], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        STUB_EXISTING_IMAGES: 'bos/api:dev bos/workspace:dev',
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const stopped = await Promise.race([
      ownedExited,
      new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
    ]);
    assert.equal(stopped, true, 'host bg worker must be stopped');
    const out = readFileSync(log, 'utf8');
    assert.ok(!out.includes('-t bos/api:dev'));
    assert.ok(!out.includes('-t bos/workspace:dev'));
    assert.ok(out.includes('-t bos/portal:dev'));
  } finally {
    try {
      process.kill(-owned.pid, 'SIGKILL');
    } catch {
      // already exited
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh fails early when a required host port is already in use', async () => {
  const { root, dir, bin } = makeStubRepo();
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    writeFileSync(
      join(dir, '.env'),
      `${readFileSync(join(dir, '.env'), 'utf8')}API_PORT=${port}\n`,
    );
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'api'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`port ${port} .*already in use`));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-dev.sh --bg logs env-load failures to the service log and stops siblings', () => {
  const { root, dir, bin } = makeStubRepo();
  try {
    writeFileSync(join(dir, 'apps', 'api', 'dist', 'main.js'), 'setInterval(() => {}, 10000);\n');
    writeFileSync(join(dir, 'apps', 'api', 'dist', 'worker.js'), 'setInterval(() => {}, 10000);\n');
    writeFileSync(join(dir, '.dev', 'zitadel-portal.env'), 'echo "portal-env-boom" >&2\nexit 17\n');
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', '--bg'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_PNPM_SLEEP: '30' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /portal exited or failed to start/);
    assert.match(r.stderr, /portal-env-boom/);
    assert.equal(existsSync(join(dir, '.dev', 'pids', 'api.pid')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lib.sh bos_check_port_conflicts catches standalone containers and ClamAV ports', () => {
  const { root, dir, bin } = makeStubRepo();
  try {
    const psLines = [
      'aaa|standalone-pg||127.0.0.1:5432->5432/tcp',
      'bbb|other-clam|other|127.0.0.1:3311->3311/tcp',
      'ccc|alt-loopback|other|127.0.0.2:443->443/tcp',
      'ddd|same-proj|bos|127.0.0.1:443->443/tcp',
    ].join('\n');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DOCKER_PS: psLines };
    const noClam = spawnSync(
      'bash',
      ['-c', `source '${dir}/infra/scripts/lib.sh' && bos_check_port_conflicts bos 0`],
      { env, encoding: 'utf8' },
    );
    assert.equal(noClam.status, 0);
    assert.match(noClam.stderr, /standalone-pg/);
    assert.doesNotMatch(noClam.stderr, /other-clam/);
    assert.doesNotMatch(noClam.stderr, /alt-loopback/);
    assert.doesNotMatch(noClam.stderr, /same-proj/);

    const withClam = spawnSync(
      'bash',
      ['-c', `source '${dir}/infra/scripts/lib.sh' && bos_check_port_conflicts bos 1`],
      { env, encoding: 'utf8' },
    );
    assert.equal(withClam.status, 0);
    assert.match(withClam.stderr, /standalone-pg/);
    assert.match(withClam.stderr, /other-clam/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lib.sh bos_load_service_env sets worker metrics port and dev-account vars safely', () => {
  const { root, dir } = makeStubRepo();
  try {
    writeFileSync(
      join(dir, '.env'),
      `${readFileSync(join(dir, '.env'), 'utf8')}METRICS_PORT=9464\nBOS_DEV_IDENTITY_API_URL=\n`,
    );
    writeFileSync(join(dir, '.dev', 'login-client.pat'), 'pat-token\n');
    const probe = (svc) =>
      spawnSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `source '${dir}/infra/scripts/lib.sh' && bos_load_service_env '${dir}' '${svc}' off && printf 'MP=%s|IDSET=%s|PAT=%s' "\${METRICS_PORT:-}" "\${BOS_DEV_IDENTITY_API_URL+set}" "\${BOS_DEV_LOGIN_CLIENT_TOKEN_FILE:-}"`,
        ],
        { encoding: 'utf8' },
      );
    assert.equal(probe('api').stdout, 'MP=9464|IDSET=set|PAT=');
    assert.equal(probe('worker').stdout, 'MP=9465|IDSET=set|PAT=');
    assert.equal(probe('workspace').stdout, `MP=9464|IDSET=|PAT=${dir}/.dev/login-client.pat`);
    assert.equal(probe('portal').stdout, `MP=9464|IDSET=|PAT=${dir}/.dev/login-client.pat`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('build-devtools.sh rejects unsupported pnpm major versions and prints --project hint', () => {
  const { root, dir, bin } = makeStubRepo();
  try {
    const bad = spawnSync('bash', [join(dir, 'infra/scripts/build-devtools.sh'), '--yes'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_PNPM_VERSION: '10.2.0' },
      encoding: 'utf8',
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /pnpm 11\.x is required/);

    const ok = spawnSync(
      'bash',
      [join(dir, 'infra/scripts/build-devtools.sh'), '--yes', '--project', 'myproj'],
      { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' },
    );
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /bash infra\/scripts\/run-dev\.sh --project myproj/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('env.sh succeeds under set -euo pipefail when fnm use 24 fails', () => {
  const home = mkdtempSync(join(tmpdir(), 'bos-env-home-'));
  try {
    const fnmDir = join(home, '.local', 'share', 'fnm');
    mkdirSync(fnmDir, { recursive: true });
    writeFileSync(
      join(fnmDir, 'fnm'),
      '#!/usr/bin/env bash\nif [[ "$1" == "env" ]]; then echo "export FNM_OK=1"; exit 0; fi\nexit 1\n',
      { mode: 0o755 },
    );
    const r = spawnSync(
      'bash',
      ['-euo', 'pipefail', '-c', `source '${join(SCRIPTS_DIR, 'env.sh')}' && echo "OK=$FNM_OK"`],
      { env: { ...process.env, HOME: home }, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'OK=1');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('apps/workspace and apps/portal Dockerfiles stage distDir for both production and dev profiles', () => {
  for (const app of ['workspace', 'portal']) {
    const dockerfile = readFileSync(join(SCRIPTS_DIR, `../../apps/${app}/Dockerfile`), 'utf8');
    assert.match(dockerfile, /production\) dist_dir=\.next ;;/);
    assert.match(dockerfile, /dev\) dist_dir=\.next-devtools ;;/);
    assert.match(dockerfile, /COPY --from=build --chown=1000:1000 \/out\/ \.\//);
  }
});

test('run-dev.sh --compiled portal rebuilds when only production .next/BUILD_ID exists', () => {
  const { root, dir, bin, log } = makeStubRepo();
  try {
    rmSync(join(dir, 'apps', 'portal', '.next-devtools', 'BUILD_ID'));
    assert.equal(existsSync(join(dir, 'apps', 'portal', '.next', 'BUILD_ID')), true);
    const r = spawnSync('bash', [join(dir, 'infra/scripts/run-dev.sh'), '--compiled', 'portal'], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(log, 'utf8');
    assert.match(out, /pnpm BOS_BUILD_PROFILE=dev .* -- --filter @bos\/portal\.\.\. build/);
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
