// Policy test (PROD-U2): the production overlay, its bootstrap service and infra/scripts/make-prod-env.sh.
// Run: node --test tools/policy/prod-compose.test.mjs
//
// No dependencies, so it runs before `pnpm install`. The YAML reader below is a copy of the one in
// compose-secrets.test.mjs (same subset: block maps and lists, flow lists, anchors, aliases, comments, block
// scalars); keep the two in step, or move it into a shared module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ensureCaddyImage } from './caddy-image.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const composeDir = new URL('../../infra/compose/', import.meta.url);

// ---------------------------------------------------------------- YAML subset reader (copy)

function stripComment(text) {
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function scalar(raw, anchors) {
  const text = raw.trim();
  if (text.startsWith('*')) {
    if (!anchors.has(text.slice(1))) throw new Error(`unknown alias ${text}`);
    return anchors.get(text.slice(1));
  }
  if (text === '{}') return {};
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return inner === ''
      ? []
      : (inner.match(/(?:[^,'"]+|'[^']*'|"[^"]*")+/g) ?? []).map((w) => scalar(w, anchors));
  }
  return text.replace(/^(["'])(.*)\1$/, '$2');
}

function parseYaml(source) {
  const rawLines = source.split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    if (/^\s*(#.*)?$/.test(raw)) continue;
    lines.push({ indent: raw.length - raw.trimStart().length, text: raw.trim(), raw, no: i + 1 });
  }
  const anchors = new Map();
  let pos = 0;

  function blockScalar(parentIndent) {
    // Raw lines deeper than the parent, including blank and comment-looking ones, belong to the scalar.
    const first = lines[pos - 1].no; // line number (1-based) of the key line
    let at = first; // index into rawLines of the line after the key
    const body = [];
    while (at < rawLines.length) {
      const raw = rawLines[at];
      const indent = raw.length - raw.trimStart().length;
      if (raw.trim() !== '' && indent <= parentIndent) break;
      body.push(raw);
      at += 1;
    }
    while (pos < lines.length && lines[pos].no <= at) pos += 1;
    return body.join('\n');
  }

  function node(indent) {
    const line = lines[pos];
    if (!line || line.indent < indent) return null;
    return line.text.startsWith('- ') || line.text === '-' ? list(line.indent) : map(line.indent);
  }

  /** A `[ ... ]` list written over several lines. */
  function flowList() {
    let text = '';
    do {
      text += ` ${stripComment(lines[pos].text)}`;
      pos += 1;
    } while (!text.trimEnd().endsWith(']') && pos < lines.length);
    return scalar(text, anchors);
  }

  function value(rest, parentIndent) {
    const text = stripComment(rest);
    let anchor;
    let body = text;
    const a = /^&(\S+)\s*(.*)$/.exec(body);
    if (a) {
      anchor = a[1];
      body = a[2];
    }
    // Compose merge tags (!reset, !override) only change how compose merges files; read the value under them.
    body = body.replace(/^!(?:reset|override)(?:\s+|$)/, '');
    let result;
    if (body === '' && lines[pos]?.text.startsWith('[') && lines[pos].indent > parentIndent) {
      result = flowList();
    } else if (body === '') {
      const next = lines[pos];
      if (
        next &&
        (next.indent > parentIndent || (next.indent === parentIndent && /^-( |$)/.test(next.text)))
      ) {
        result = node(next.indent);
      } else {
        result = null;
      }
    } else if (body === '|' || body === '>' || /^[|>][+-]?$/.test(body)) {
      result = blockScalar(parentIndent);
    } else {
      result = scalar(body, anchors);
    }
    if (anchor) anchors.set(anchor, result);
    return result;
  }

  function map(indent) {
    const out = {};
    while (pos < lines.length && lines[pos].indent === indent && !/^-( |$)/.test(lines[pos].text)) {
      const line = lines[pos];
      const m = /^("[^"]*"|'[^']*'|[^\s:][^:]*?):(?:\s+(.*))?$/.exec(stripComment(line.text));
      if (!m) throw new Error(`cannot read line ${line.no}: ${line.text}`);
      pos += 1;
      const key = m[1].replace(/^(["'])(.*)\1$/, '$2');
      if (key === '<<') {
        const merged = scalar(m[2] ?? '', anchors);
        Object.assign(out, merged);
      } else {
        out[key] = value(m[2] ?? '', indent);
      }
    }
    return out;
  }

  function list(indent) {
    const out = [];
    while (pos < lines.length && lines[pos].indent === indent && /^-( |$)/.test(lines[pos].text)) {
      const line = lines[pos];
      const rest = line.text.replace(/^-\s*/, '');
      const offset = line.text.length - rest.length;
      if (rest === '') {
        pos += 1;
        out.push(node(indent + 1));
      } else if (/^("[^"]*"|'[^']*'|[^\s:'"*&[{][^:]*?):(\s|$)/.test(stripComment(rest))) {
        // `- key: value`: the item is a map whose first line is the rest of this one.
        lines[pos] = { ...line, indent: indent + offset, text: rest };
        out.push(map(indent + offset));
      } else {
        pos += 1;
        out.push(value(rest, indent));
      }
    }
    return out;
  }

  const root = node(0);
  if (pos < lines.length) throw new Error(`unparsed content from line ${lines[pos].no}`);
  return root ?? {};
}

// ---------------------------------------------------------------- helpers

/** Whether `docker compose` runs here; renders are skipped without it. */
const hasDockerComposeEarly = () =>
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

const raw = (name) => readFileSync(new URL(name, composeDir), 'utf8');
const base = parseYaml(raw('compose.yaml'));
const prodText = raw('compose.prod.yaml');
const prod = parseYaml(prodText);
const svc = (doc, name) => doc.services?.[name] ?? {};
const volumeText = (v) => (typeof v === 'string' ? v : String(v?.source ?? ''));
const portsOf = (s) => (s.ports ?? []).map(String);

// ---------------------------------------------------------------- compose.prod.yaml

test('compose.prod.yaml has no .dev reference, in its text or its mounts and env files', () => {
  assert.doesNotMatch(prodText, /\.dev\//, 'compose.prod.yaml mentions .dev/');
  for (const [name, s] of Object.entries(prod.services ?? {})) {
    for (const v of s.volumes ?? []) {
      assert.doesNotMatch(volumeText(v), /\.dev\b/, `${name} mounts ${volumeText(v)}`);
    }
    for (const e of s.env_file ?? []) {
      assert.doesNotMatch(
        typeof e === 'string' ? e : e.path,
        /\.dev\b/,
        `${name} reads ${JSON.stringify(e)}`,
      );
    }
  }
});

// The release builder runs `docker compose config --no-interpolate`. Older compose versions (the GitHub runner's)
// then split a short-syntax volume on every colon, including the ones inside `${VAR:?message}`, and refuse it.
test('compose.prod.yaml interpolates mount paths only in long-syntax volumes', () => {
  for (const [name, s] of Object.entries(prod.services ?? {})) {
    for (const v of s.volumes ?? []) {
      if (typeof v === 'string') {
        assert.doesNotMatch(v, /\$\{/, `${name} uses a short-syntax volume with a variable: ${v}`);
      }
    }
  }
});

test('the four app services mount the edge CA from the runtime directory in prod', () => {
  const mount = prod['x-prod-ca-mount'];
  assert.equal(mount?.source, '${BOS_RUNTIME_DIR:?set BOS_RUNTIME_DIR in .env}/caddy-root.crt');
  assert.equal(mount?.target, '/certs/caddy-root.crt');
  assert.equal(mount?.read_only, 'true');
  assert.equal(mount?.bind?.create_host_path, 'false');
  for (const name of ['api', 'worker', 'workspace', 'portal']) {
    assert.ok(
      (svc(prod, name).volumes ?? []).includes(mount),
      `${name} does not use the prod CA mount`,
    );
  }
});

test('compose.yaml lets prod move the CA and the seed outputs out of .dev', () => {
  assert.equal(base['x-ca-mount']?.source, '${BOS_CA_CERT_PATH:-../../.dev/caddy-root.crt}');
  for (const name of ['api', 'worker', 'workspace', 'portal']) {
    for (const e of svc(base, name).env_file ?? []) {
      // BOS_RUNTIME_DIR alone is enough: .dev is only the fallback when neither is set.
      assert.match(
        e.path,
        /^\$\{BOS_ZITADEL_ENV_DIR:-\$\{BOS_RUNTIME_DIR:-\.\.\/\.\.\/\.dev\}\}\/zitadel(-api|-portal|-workspace)?\.env$/,
        name,
      );
    }
  }
});

test('zitadel-api takes separate expiries for the bootstrap and the Login UI tokens in prod', () => {
  const env = svc(prod, 'zitadel-api').environment ?? {};
  assert.match(
    env.ZITADEL_FIRSTINSTANCE_ORG_MACHINE_PAT_EXPIRATIONDATE,
    /^\$\{ZITADEL_PAT_EXPIRATION:\?/,
  );
  assert.match(
    env.ZITADEL_FIRSTINSTANCE_ORG_LOGINCLIENT_PAT_EXPIRATIONDATE,
    /^\$\{ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION:\?set ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION in \.env/,
  );
  const example = readFileSync(join(repo, '.env.example'), 'utf8');
  assert.match(example, /^# ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION=\d{4}-\d{2}-\d{2}T00:00:00Z$/m);
});

test('zitadel-api creates new instances with the left-aligned email template, in prod and dev', () => {
  const mount = '../zitadel/email-template.yaml:/etc/zitadel/email-template.yaml:ro';
  for (const [name, doc] of [
    ['compose.prod.yaml', prod],
    ['compose.yaml', base],
  ]) {
    const zitadel = svc(doc, 'zitadel-api');
    assert.match(
      String(zitadel.command),
      /^start-from-init .*--config \/etc\/zitadel\/email-template\.yaml(\s|$)/,
      `${name} zitadel-api command`,
    );
    assert.ok((zitadel.volumes ?? []).map(volumeText).includes(mount), `${name} mounts ${mount}`);
  }
  // The prod command replaces the dev one, so it must keep the SMTP bootstrap config as well.
  assert.match(
    String(svc(prod, 'zitadel-api').command),
    /--config \/etc\/zitadel\/smtp-bootstrap\.yaml/,
  );
  assert.ok(existsSync(join(repo, 'infra/zitadel/email-template.yaml')));
});

test('api and worker clear SMTP_ALLOW_PLAINTEXT and require SMTP_URL and MAIL_FROM in prod', () => {
  for (const name of ['api', 'worker']) {
    const env = svc(prod, name).environment ?? {};
    assert.equal(env.SMTP_ALLOW_PLAINTEXT, '', `${name} must clear SMTP_ALLOW_PLAINTEXT`);
    assert.equal(env.SMTP_URL, '${SMTP_URL:?set SMTP_URL in .env}');
    assert.equal(env.MAIL_FROM, '${MAIL_FROM:?set MAIL_FROM in .env}');
  }
});

test('prod caddy publishes HTTPS on one high port only, never host :80 or :443', () => {
  const caddy = svc(prod, 'caddy');
  assert.deepEqual(portsOf(caddy), ['${BIND_ADDR:-127.0.0.1}:${CADDY_HTTPS_PORT:-8443}:443']);
  for (const port of portsOf(caddy)) {
    const host = port.split(':').slice(0, -1).join(':');
    assert.doesNotMatch(host, /(^|:)(80|443)$/, `caddy publishes host port in ${port}`);
  }
  const env = caddy.environment ?? {};
  assert.equal(env.CADDY_TLS, '${CADDY_TLS:-internal}');
  // The default is the pinned edge gateway, checked in 'prod pins the edge network ...' below.
  assert.match(env.CADDY_TRUSTED_PROXIES, /^\$\{CADDY_TRUSTED_PROXIES:-[^}]+\}$/);
  assert.equal(env.ENTRY_HOST, '${ENTRY_HOST:-bos.localhost}');
});

test('base caddy knows the entry host and the trusted proxies', () => {
  const caddy = svc(base, 'caddy');
  assert.equal(caddy.environment?.ENTRY_HOST, '${ENTRY_HOST:-bos.localhost}');
  assert.equal(
    caddy.environment?.CADDY_TRUSTED_PROXIES,
    '${CADDY_TRUSTED_PROXIES:-127.0.0.1/8 ::1/128}',
  );
  assert.ok(caddy.networks?.edge?.aliases?.includes('${ENTRY_HOST:-bos.localhost}'));
});

test('zitadel-login has a local bos/ image name', () => {
  assert.match(String(svc(base, 'zitadel-login').image), /^bos\/zitadel-login:/);
});

test('bootstrap-prod is a backend-only tool that reaches ZITADEL internally with the public Host', () => {
  const s = svc(prod, 'bootstrap-prod');
  assert.deepEqual(s.profiles, ['tools']);
  assert.deepEqual(s.networks, ['backend'], 'bootstrap-prod must not join edge');
  // No command: the bos/seed-zitadel image's CMD runs dist/bootstrap-prod.js (checked in the dev-content test).
  assert.equal(s.command, undefined);
  const env = s.environment ?? {};
  assert.equal(env.ZITADEL_INTERNAL_URL, 'http://zitadel-api:8080');
  assert.equal(env.ZITADEL_HOST_HEADER, '${AUTH_HOST:?set AUTH_HOST in .env}');
  assert.equal(env.OIDC_ISSUER, 'https://${AUTH_HOST:?set AUTH_HOST in .env}');
  assert.equal(env.BOS_RUNTIME_DIR, '/runtime');
  assert.equal(String(s.restart), 'no');
  const volumes = (s.volumes ?? []).map(volumeText);
  assert.deepEqual(volumes, [
    '${BOS_RUNTIME_DIR:?set BOS_RUNTIME_DIR in .env}',
    'zitadel-admin:/zitadel/admin:rw',
  ]);
  const runtime = s.volumes[0];
  assert.equal(runtime.type, 'bind');
  assert.equal(runtime.target, '/runtime');
  assert.equal(String(runtime.read_only), 'false');
  for (const v of volumes) assert.doesNotMatch(v, /\.dev\b/);
  assert.equal(s.deploy?.resources?.limits?.memory, '256M');
});

/**
 * True when Caddy's `path` matcher with these patterns matches the path: a trailing `*` is a prefix match, anything
 * else is exact (the only two forms auth-restricted.caddy uses).
 */
const caddyPathMatches = (patterns, path) =>
  patterns.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p));

test('api and worker reach ZITADEL internally with the public Host, and the public auth host stays restricted', () => {
  for (const name of ['api', 'worker']) {
    const env = svc(prod, name).environment ?? {};
    assert.equal(env.ZITADEL_API_URL, 'http://zitadel-api:8080', `${name} ZITADEL_API_URL`);
    assert.equal(env.ZITADEL_HOST_HEADER, '${AUTH_HOST:?set AUTH_HOST in .env}', `${name} host`);
    // zitadel-api is on backend; the internal URL needs the service there too.
    assert.ok((svc(base, name).networks ?? []).includes('backend'), `${name} is not on backend`);
  }
  assert.ok((svc(base, 'zitadel-api').networks ?? []).includes('backend'));

  const restricted = readFileSync(join(repo, 'infra/caddy/auth-restricted.caddy'), 'utf8');
  const matcher = restricted.match(/^@auth_denied not path (.+)$/m);
  assert.ok(matcher, 'an @auth_denied matcher');
  assert.match(restricted, /handle @auth_denied \{\s*respond 404\s*\}/);
  const allowed = matcher[1].trim().split(/\s+/);
  for (const path of [
    '/zitadel.user.v2.UserService/AddHumanUser',
    '/zitadel.management.v1.ManagementService/GetMyOrg',
    '/management/v1/orgs/me',
    '/admin/v1/orgs/_search',
    '/v2/users',
  ]) {
    assert.equal(caddyPathMatches(allowed, path), false, `the public auth host allows ${path}`);
  }
  assert.ok(caddyPathMatches(allowed, '/oauth/v2/token'), 'sign-in paths stay open');
  assert.match(
    readFileSync(join(repo, 'infra/caddy/Caddyfile'), 'utf8'),
    /import \/etc\/caddy\/auth\.d\/\*/,
  );
});

test('the public auth host sends ZITADEL email links it does not serve (console, v1 login) to the workspace', () => {
  // "Password changed" links to /ui/console and "domain claimed" to /ui/login; ZITADEL has no setting for either.
  const restricted = readFileSync(join(repo, 'infra/caddy/auth-restricted.caddy'), 'utf8');
  const matcher = restricted.match(/^@email_links path (.+)$/m);
  assert.ok(matcher, 'an @email_links matcher');
  const paths = matcher[1].trim().split(/\s+/);
  for (const path of ['/ui/console', '/ui/console/', '/ui/login', '/ui/login/login']) {
    assert.ok(caddyPathMatches(paths, path), `${path} is redirected`);
  }
  for (const path of ['/ui/consolex', '/ui/v2/login/loginname', '/oauth/v2/token']) {
    assert.equal(caddyPathMatches(paths, path), false, `${path} is not redirected`);
  }
  assert.match(restricted, /^redir @email_links https:\/\/\{\$APP_HOST\}\/ 302$/m);
  assert.match(svc(base, 'caddy').environment?.APP_HOST ?? '', /APP_HOST/);
});

test('the public auth host sends a bare "/" to the workspace, not to a login with no app to return to', () => {
  // A login started at https://auth.<domain>/ has no auth request, so it ends on Login V2's /signedin page.
  // Caddy runs redir before rewrite whatever the order in the file, so this wins over the Caddyfile's "/" rewrite.
  const restricted = readFileSync(join(repo, 'infra/caddy/auth-restricted.caddy'), 'utf8');
  assert.match(restricted, /^redir \/ https:\/\/\{\$APP_HOST\}\/ 302$/m);
});

const authSource = (p) => readFileSync(join(repo, p), 'utf8');
const authPathOf = (url) =>
  new URL(url.replace(/\{\{\.(\w+)\}\}/g, 'x'), 'https://auth.example.com').pathname;

/** The path of every auth-host URL the product sends a browser to, read from the code that builds them. */
function authHostPathsSent() {
  const constant = (text, name) => {
    const m = text.match(new RegExp(`const ${name} =\\s*'([^']+)'`));
    assert.ok(m, `${name} in source`);
    return m[1];
  };

  // Invite and password-set links the API asks ZITADEL to mail (zitadel-admin.client.ts loginV2Link).
  const admin = authSource('apps/api/src/platform/users/zitadel-admin.client.ts');
  const loginBase = constant(admin, 'LOGIN_V2_BASE_PATH');
  const sent = [
    loginBase + constant(admin, 'LOGIN_V2_INVITE_PATH'),
    loginBase + constant(admin, 'LOGIN_V2_PASSWORD_SET_PATH'),
  ];
  // ZITADEL builds its own reset, verify and OTP links on the Login V2 base URI bootstrap-prod requires.
  const bootstrap = authSource('tools/seed-zitadel/src/bootstrap-prod.ts');
  const loginV2Base = bootstrap.match(/const loginV2BaseUri = `\$\{deps\.issuer\}([^`]+)`/);
  assert.ok(loginV2Base, 'loginV2BaseUri in bootstrap-prod');
  for (const page of ['', 'verify', 'password/set', 'otp/time-based', 'login', 'signedin']) {
    sent.push(loginV2Base[1] + page);
  }
  // OIDC: the apps read endpoints from discovery; these are the ones ZITADEL's discovery document names.
  sent.push(
    '/.well-known/openid-configuration',
    '/oauth/v2/authorize',
    '/oauth/v2/token',
    '/oauth/v2/keys',
    '/oidc/v1/userinfo',
    '/oidc/v1/end_session',
  );
  return sent.map(authPathOf);
}

test('every auth-host URL the product sends is allowed by auth-restricted.caddy; the rest go to the app hosts', () => {
  const restricted = readFileSync(join(repo, 'infra/caddy/auth-restricted.caddy'), 'utf8');
  const allowed = restricted
    .match(/^@auth_denied not path (.+)$/m)[1]
    .trim()
    .split(/\s+/);
  for (const path of authHostPathsSent()) {
    assert.ok(caddyPathMatches(allowed, path), `the auth host refuses ${path}`);
  }

  // Known gap: ZITADEL v4.20.8 builds the "Set up your account" (init code) link on the v1 login whatever the
  // Login V2 base URI (internal/api/ui/login/init_user_handler.go InitUserLinkTemplate). Only users made outside
  // Business OS get it: the API creates people with user v2 CreateUser and an invite code, which sends no init code.
  // The v1 login stays closed; the link goes to the workspace and loses its code.
  const emailLinks = restricted
    .match(/^@email_links path (.+)$/m)[1]
    .trim()
    .split(/\s+/);
  const init = authPathOf(
    '/ui/login/user/init?userID=x&loginname={{.LoginName}}&code={{.Code}}&orgID=x&passwordset={{.PasswordSet}}&authRequestID=',
  );
  assert.equal(caddyPathMatches(allowed, init), false, 'the v1 init page stays closed');
  assert.ok(caddyPathMatches(emailLinks, init), 'the v1 init link is sent to the workspace');

  // Callbacks, post-logout and the after-sign-in default are on the workspace and portal hosts, never the auth host.
  const bootstrap = authSource('tools/seed-zitadel/src/bootstrap-prod.ts');
  assert.match(bootstrap, /const redirectUri = `\$\{origin\}\/auth\/callback`/);
  assert.match(bootstrap, /const postLogoutUri = `\$\{origin\}\/`/);
  assert.match(bootstrap, /ensureApp\(\s*APP_NAME,\s*(?:trimTrailingSlashes\()?deps\.workspaceUrl/);
  assert.match(
    bootstrap,
    /ensureApp\(\s*PORTAL_APP_NAME,\s*(?:trimTrailingSlashes\()?deps\.portalUrl/,
  );
  assert.match(bootstrap, /const signedInRedirect = `\$\{deps\.workspaceUrl\}\/`/);
});

// CI has docker (the checks job runs this file), so there a missing docker is a failure, not a skip.
const dockerReady = spawnSync('docker', ['info'], { encoding: 'utf8' }).status === 0;

test(
  'the real Caddy, with the prod snippets, proxies the sign-in paths and refuses or redirects the rest on the auth host',
  {
    skip: dockerReady || process.env.CI ? false : 'docker is not available (CI fails instead)',
    timeout: 120_000,
  },
  async () => {
    // Both auth-host upstreams answer from a second Caddy in the same container, with a marker header. The API
    // upstream is h2c, so the stub speaks h2c too.
    const dir = mkdtempSync(join(tmpdir(), 'bos-auth-caddy-'));
    const name = `bos-auth-allowlist-${process.pid}-${Date.now()}`;
    writeFileSync(
      join(dir, 'stub.caddy'),
      [
        '{',
        '\tadmin off',
        '\tauto_https off',
        '\tservers {',
        '\t\tprotocols h1 h2c',
        '\t}',
        '}',
        'http://:3000 {',
        '\theader X-Stub login',
        '\trespond 200',
        '}',
        'http://:8080 {',
        '\theader X-Stub api',
        '\trespond 200',
        '}',
        '',
      ].join('\n'),
    );
    const caddyDir = join(repo, 'infra/caddy');
    const mount = (file, target) => ['-v', `${join(caddyDir, file)}:${target}:ro`];
    try {
      ensureCaddyImage(svc(base, 'caddy').image);
      const run = spawnSync(
        'docker',
        [
          'run',
          '-d',
          '--rm',
          '--name',
          name,
          '-p',
          '127.0.0.1::443',
          '--add-host',
          'zitadel-api:127.0.0.1',
          '--add-host',
          'zitadel-login:127.0.0.1',
          '-e',
          'AUTH_HOST=auth.example.test',
          '-e',
          'APP_HOST=app.example.test',
          '-e',
          'MAIL_UPSTREAM=127.0.0.1:9',
          ...mount('Caddyfile', '/etc/caddy/Caddyfile'),
          ...mount('auth-restricted.caddy', '/etc/caddy/auth.d/restricted.caddy'),
          ...mount('api-restricted.caddy', '/etc/caddy/api.d/restricted.caddy'),
          ...mount('mail-disabled.caddy', '/etc/caddy/mail.d/disabled.caddy'),
          '-v',
          `${join(dir, 'stub.caddy')}:/stub/Caddyfile:ro`,
          '--entrypoint',
          'sh',
          svc(base, 'caddy').image,
          '-c',
          'caddy run --config /stub/Caddyfile --adapter caddyfile & exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile',
        ],
        { encoding: 'utf8' },
      );
      assert.equal(run.status, 0, `docker run failed: ${run.error?.message ?? run.stderr}`);
      const port = Number(
        spawnSync('docker', ['port', name, '443/tcp'], { encoding: 'utf8' }).stdout.match(
          /:(\d+)\s*$/m,
        )?.[1],
      );
      assert.ok(port > 0, 'caddy publishes 443');

      // Caddy signs the auth host with its own CA (`tls internal`); trust that root only, not every certificate.
      let ca = '';
      const caDeadline = Date.now() + 30_000;
      for (;;) {
        ca = spawnSync(
          'docker',
          ['exec', name, 'cat', '/data/caddy/pki/authorities/local/root.crt'],
          { encoding: 'utf8' },
        ).stdout;
        if (ca) break;
        if (Date.now() > caDeadline) throw new Error('caddy wrote no local root CA in 30 s');
        await new Promise((r) => setTimeout(r, 250));
      }

      // A raw path, so dot segments reach Caddy as sent (fetch and URL would resolve them first).
      const send = (path, method = 'GET') =>
        new Promise((resolve, reject) => {
          const req = httpsRequest(
            {
              host: '127.0.0.1',
              port,
              path,
              method,
              servername: 'auth.example.test',
              headers: { host: 'auth.example.test' },
              ca,
            },
            (res) => {
              res.resume();
              res.on('end', () =>
                resolve({
                  status: res.statusCode,
                  stub: res.headers['x-stub'],
                  location: res.headers.location,
                }),
              );
            },
          );
          req.setTimeout(5_000, () => req.destroy(new Error(`${method} ${path} timed out`)));
          req.on('error', reject);
          req.end();
        });
      // Ready when both stub upstreams answer through the main Caddy (before that it may answer 502).
      const deadline = Date.now() + 30_000;
      for (;;) {
        const ready = await Promise.all([send('/oauth/v2/keys'), send('/ui/v2/login')]).then(
          ([api, login]) => api.stub === 'api' && login.stub === 'login',
          (error) => error,
        );
        if (ready === true) break;
        if (Date.now() > deadline) throw new Error(`caddy not ready after 30 s: ${ready}`);
        await new Promise((r) => setTimeout(r, 250));
      }

      for (const path of [...authHostPathsSent(), '/assets/v1/x/policy/label/logo']) {
        const res = await send(path);
        const upstream = path.startsWith('/ui/v2/login') ? 'login' : 'api';
        assert.deepEqual([res.status, res.stub], [200, upstream], `${path} reaches ${upstream}`);
      }
      for (const [path, method] of [
        ['/management/v1/orgs/me', 'GET'],
        ['/admin/v1/orgs/_search', 'POST'],
        ['/auth/v1/users/me', 'GET'],
        ['/v2/users', 'POST'],
        ['/zitadel.user.v2.UserService/AddHumanUser', 'POST'],
        ['/api/oauth/v2/token', 'POST'],
        ['/saml/v2/metadata', 'GET'],
        ['/ui/v2/loginx', 'GET'],
        ['/oauth/v2/../../management/v1/orgs/me', 'GET'],
        ['//management/v1/orgs/me', 'GET'],
      ]) {
        const res = await send(path, method);
        assert.deepEqual([res.status, res.stub], [404, undefined], `${method} ${path} is refused`);
      }
      for (const path of [
        '/',
        '/ui/console',
        '/ui/console/users',
        '/ui/login',
        '/ui/login/user/init?code=x',
        '/oauth/v2/../../ui/console',
      ]) {
        const res = await send(path);
        assert.deepEqual(
          [res.status, res.location, res.stub],
          [302, 'https://app.example.test/', undefined],
          `${path} goes to the workspace`,
        );
      }
    } finally {
      spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('prod api takes the optional Postal public key; nothing generates a Postal secret', () => {
  // Postal signs its bounce webhook with its own RSA key; the api verifies it with the public half, pasted from
  // Postal by the operator. Optional, so a deploy without Postal starts (the hook then answers 401).
  const env = svc(prod, 'api').environment ?? {};
  assert.equal(env.POSTAL_WEBHOOK_PUBLIC_KEY, '${POSTAL_WEBHOOK_PUBLIC_KEY:-}');
  assert.equal('POSTAL_WEBHOOK_SECRET' in env, false, 'the HMAC secret is gone');
  assert.equal('POSTAL_WEBHOOK_PUBLIC_KEY' in (svc(prod, 'worker').environment ?? {}), false);
  assert.match(prodText, /POSTAL_WEBHOOK_PUBLIC_KEY/);

  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    const output = runScript(['--out', out, '--runtime-dir', join(dir, 'runtime')], { dir });
    const env = parseEnv(readWithMode(out).text);
    // A random value is not a key: the api would refuse to start on it.
    assert.equal(
      'POSTAL_WEBHOOK_SECRET' in env,
      false,
      'make-prod-env.sh writes POSTAL_WEBHOOK_SECRET',
    );
    assert.equal(
      'POSTAL_WEBHOOK_PUBLIC_KEY' in env,
      false,
      'make-prod-env.sh writes the Postal key',
    );
    assert.match(output, /POSTAL_WEBHOOK_PUBLIC_KEY/, 'the next steps name the Postal key');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mailpit is not defined in compose.yaml or compose.prod.yaml', () => {
  assert.equal('mailpit' in (base.services ?? {}), false);
  assert.equal('mailpit' in (prod.services ?? {}), false);
});

// ---------------------------------------------------------------- make-prod-env.sh

const SECRET_KEYS = [
  'POSTGRES_PASSWORD',
  'BOS_DB_OWNER_PASSWORD',
  'BOS_DB_APP_PASSWORD',
  'ZITADEL_DB_PASSWORD',
  'PGBACKREST_REPO1_CIPHER_PASS',
  'RESTIC_PASSWORD',
  'VALKEY_PASSWORD',
  'VALKEY_API_PASSWORD',
  'VALKEY_WORKER_PASSWORD',
  'VALKEY_WORKSPACE_PASSWORD',
  'VALKEY_PORTAL_PASSWORD',
  'ZITADEL_MASTERKEY',
  'ZITADEL_ADMIN_PASSWORD',
  'ZITADEL_LOGIN_COOKIE_SECRET',
  'DOCS_LINK_SECRET',
  'FIELD_ENC_KEYS',
  'SESSION_ENC_KEY',
  'PORTAL_SESSION_ENC_KEY',
];
const REQUIRED_KEYS = [
  ...SECRET_KEYS,
  'ZITADEL_ADMIN_USERNAME',
  'ZITADEL_PAT_EXPIRATION',
  'ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION',
  'SESSION_ENC_KEY_ID',
  'PORTAL_SESSION_ENC_KEY_ID',
  'ENTRY_HOST',
  'AUTH_HOST',
  'APP_HOST',
  'API_HOST',
  'PORTAL_HOST',
  'MAIL_HOST',
  'CADDY_TLS',
  'BIND_ADDR',
  'CADDY_HTTPS_PORT',
  'CADDY_TRUSTED_PROXIES',
  'BOS_RUNTIME_DIR',
  'BOS_CA_CERT_PATH',
  'BOS_ZITADEL_ENV_DIR',
  'SMTP_URL',
  'MAIL_FROM',
];

/** Dotenv lines as compose reads them: a single-quoted value is taken literally, without the quotes. */
const parseEnv = (text) =>
  Object.fromEntries(
    text
      .split('\n')
      .map((line) => /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line))
      .filter(Boolean)
      .map((m) => [m[1], m[2].replace(/^'(.*)'$/, '$1')]),
  );

/** Mode and text through one descriptor, so the file checked is the file read. */
const readWithMode = (path) => {
  const fd = openSync(path, 'r');
  try {
    return { mode: fstatSync(fd).mode & 0o777, text: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
};

/** Replaces the content of an existing file and sets its mode, through one descriptor. */
const rewrite = (path, text, mode) => {
  const fd = openSync(path, 'r+');
  try {
    ftruncateSync(fd);
    writeSync(fd, text, 0);
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
};

/** HOME and XDG_STATE_HOME point into the test directory, so a default runtime dir never lands in the real home. */
const scriptEnv = (dir, extra = {}) => ({
  ...process.env,
  HOME: join(dir, 'home'),
  XDG_STATE_HOME: join(dir, 'state'),
  ...extra,
});

// make-prod-env.sh refuses a .env without ZITADEL's mail provider (applied only on the instance's first start).
const ZITADEL_SMTP_ARGS = [
  '--zitadel-smtp-host',
  'smtp.example.com:587',
  '--zitadel-smtp-from',
  'login@example.com',
];

const spawnScript = (args, { dir, cwd = repo, env = {} }) =>
  spawnSync('bash', [join(repo, 'infra/scripts/make-prod-env.sh'), ...args, ...ZITADEL_SMTP_ARGS], {
    cwd,
    env: scriptEnv(dir, env),
    encoding: 'utf8',
  });

const runScript = (args, opts) => {
  const result = spawnScript(args, opts);
  assert.equal(result.status, 0, `make-prod-env.sh failed: ${result.stderr}`);
  return `${result.stdout}\n${result.stderr}`;
};

const SMTP_WITH_DOLLAR = 'smtps://user:p$HOME_ss@smtp.example.com:465';

/** `--smtp-url-file <temp file>` for a URL: the script refuses the URL on the command line (argv, shell history). */
const smtpFileArgs = (dir, url) => {
  const path = mkdtempSync(join(dir, 'smtp-'));
  writeFileSync(join(path, 'url'), `${url}\n`, { mode: 0o600 });
  return ['--smtp-url-file', join(path, 'url')];
};

test('make-prod-env.sh writes a complete 0600 .env without printing a secret, and keeps values on re-run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    const args = [
      '--out',
      out,
      '--runtime-dir',
      join(dir, 'runtime'),
      ...smtpFileArgs(dir, 'smtps://u:p@smtp.example.com:465'),
    ];
    const output = runScript(args, { dir });
    const first = readWithMode(out);
    assert.equal(first.mode, 0o600);
    assert.equal(statSync(join(dir, 'runtime')).mode & 0o777, 0o700);
    const env = parseEnv(first.text);

    for (const key of REQUIRED_KEYS) assert.ok(key in env, `missing ${key}`);
    for (const key of SECRET_KEYS) {
      assert.ok(env[key].length >= 16, `${key} is empty or short`);
      assert.equal(output.includes(env[key]), false, `${key} value was printed`);
    }
    assert.equal(env.ZITADEL_MASTERKEY.length, 32);
    assert.match(env.ZITADEL_ADMIN_PASSWORD, /^Bos-[0-9a-f]{16}-Aa1#$/);
    assert.match(env.FIELD_ENC_KEYS, /^k1:[A-Za-z0-9+/]{43}=$/);
    assert.match(env.ZITADEL_PAT_EXPIRATION, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
    // The Login UI token outlives the bootstrap one: about a year against 30 days.
    assert.match(env.ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
    const days = (iso) => (Date.parse(iso) - Date.now()) / 86_400_000;
    assert.ok(days(env.ZITADEL_PAT_EXPIRATION) <= 31, 'bootstrap PAT expiry is short');
    assert.ok(days(env.ZITADEL_LOGIN_CLIENT_PAT_EXPIRATION) >= 363, 'Login UI PAT lasts a year');
    assert.equal(env.CADDY_TLS, 'internal');
    assert.equal(env.BOS_RUNTIME_DIR, realpathSync(join(dir, 'runtime')));
    assert.equal(env.BOS_ZITADEL_ENV_DIR, env.BOS_RUNTIME_DIR);
    assert.equal(env.BOS_CA_CERT_PATH, `${env.BOS_RUNTIME_DIR}/caddy-root.crt`);
    assert.equal(env.MAIL_FROM, 'Business OS <no-reply@bos.techrida.com>');
    for (const key of ['MAIL_FROM', 'CADDY_TRUSTED_PROXIES', 'SMTP_URL', 'BOS_RUNTIME_DIR']) {
      assert.match(first.text, new RegExp(`^${key}='[^']*'$`, 'm'), `${key} is not single-quoted`);
    }
    const keys = Object.keys(env);
    assert.equal(keys.includes('SMTP_ALLOW_PLAINTEXT'), false);
    assert.deepEqual(
      keys.filter((k) => k.startsWith('BOS_DEV_')),
      [],
    );

    // Re-run: nothing changes. Then empty one secret: only that one is refilled.
    const before = first.text;
    runScript(args, { dir });
    assert.equal(readWithMode(out).text, before);
    rewrite(out, before.replace(/^VALKEY_PASSWORD=.*$/m, 'VALKEY_PASSWORD='), 0o644);
    const refill = runScript(args, { dir });
    const refilled = readWithMode(out);
    const after = parseEnv(refilled.text);
    assert.equal(refilled.mode, 0o600, 'mode is restored on every run');
    assert.notEqual(after.VALKEY_PASSWORD, '');
    assert.equal(refill.includes(after.VALKEY_PASSWORD), false);
    for (const key of SECRET_KEYS.filter((k) => k !== 'VALKEY_PASSWORD')) {
      assert.equal(after[key], env[key], `${key} changed on re-run`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh keeps the runtime dir out of the checkout and reuses the one the .env names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    // From the test dir as cwd: the old default (./runtime) would have appeared right there.
    runScript(['--out', out], { dir, cwd: dir });
    const stateDefault = join(dir, 'state', 'bos', 'runtime');
    const env = parseEnv(readWithMode(out).text);
    assert.equal(env.BOS_RUNTIME_DIR, realpathSync(stateDefault));
    assert.equal(env.BOS_ZITADEL_ENV_DIR, env.BOS_RUNTIME_DIR);
    assert.equal(existsSync(join(dir, 'runtime')), false, 'a runtime dir appeared in the cwd');

    // From another directory, with another XDG_STATE_HOME: the .env still decides, and no second dir appears.
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    const before = readWithMode(out).text;
    runScript(['--out', out], { dir, cwd: elsewhere, env: { XDG_STATE_HOME: join(dir, 'other') } });
    assert.equal(readWithMode(out).text, before);
    assert.equal(existsSync(join(dir, 'other')), false);
    assert.equal(existsSync(join(elsewhere, 'runtime')), false);

    // Naming the same dir again is fine; naming another one is refused and changes nothing.
    runScript(['--out', out, '--runtime-dir', stateDefault], { dir, cwd: elsewhere });
    const moved = spawnScript(['--out', out, '--runtime-dir', join(dir, 'moved')], { dir });
    assert.equal(moved.status, 2);
    assert.match(moved.stderr, /differs from BOS_RUNTIME_DIR/);
    assert.equal(existsSync(join(dir, 'moved')), false);
    assert.equal(readWithMode(out).text, before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh refuses a runtime dir inside the repository checkout and creates nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  // A name no checkout has, so the test proves the script did not create it.
  const inRepo = join(repo, `.make-prod-env-test-runtime-${process.pid}`);
  try {
    const fromFlag = join(dir, 'flag.env');
    const flag = spawnScript(['--out', fromFlag, '--runtime-dir', inRepo], { dir });
    assert.equal(flag.status, 2, '--runtime-dir inside the checkout was accepted');
    assert.match(flag.stderr, /inside the repository checkout/);
    assert.match(flag.stderr, /move BOS_RUNTIME_DIR outside the checkout/);
    assert.equal(existsSync(fromFlag), false);

    const fromEnv = join(dir, 'existing.env');
    const before = `BOS_RUNTIME_DIR='${inRepo}'\n`;
    writeFileSync(fromEnv, before, { mode: 0o600 });
    const existing = spawnScript(['--out', fromEnv], { dir });
    assert.equal(existing.status, 2, 'BOS_RUNTIME_DIR inside the checkout was accepted');
    assert.match(existing.stderr, /inside the repository checkout/);
    assert.equal(readWithMode(fromEnv).text, before);

    // A `..` through a part that does not exist yet still lands in the checkout: refused too.
    // String concatenation, not join(), which would fold the `..` away before the script sees it.
    const sneaky = `${dir}/missing${'/..'.repeat(dir.split('/').length + 1)}${inRepo}`;
    const escape = spawnScript(['--out', join(dir, 'sneaky.env'), '--runtime-dir', sneaky], {
      dir,
    });
    assert.equal(escape.status, 2, 'a .. path into the checkout was accepted');
    assert.equal(existsSync(inRepo), false, 'a runtime dir appeared in the checkout');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(inRepo, { recursive: true, force: true });
  }
});

test('make-prod-env.sh refuses an existing unquoted SMTP_URL with a $ without printing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    for (const [i, line] of [
      `SMTP_URL=${SMTP_WITH_DOLLAR}`,
      `SMTP_URL="${SMTP_WITH_DOLLAR}"`,
    ].entries()) {
      const out = join(dir, `smtp-${i}.env`);
      writeFileSync(out, `${line}\n`, { mode: 0o600 });
      const result = spawnScript(['--out', out, '--runtime-dir', join(dir, 'runtime')], { dir });
      assert.equal(result.status, 2, `${line} was accepted`);
      assert.match(result.stderr, /wrap the value in single quotes/);
      assert.equal(
        `${result.stdout}${result.stderr}`.includes('p$HOME_ss'),
        false,
        'the value was echoed',
      );
      assert.equal(readWithMode(out).text, `${line}\n`);
    }
    // Single-quoted, or without a `$`, it is kept as it is.
    for (const line of [
      `SMTP_URL='${SMTP_WITH_DOLLAR}'`,
      'SMTP_URL=smtps://u:p@smtp.example.com:465',
    ]) {
      const out = join(dir, 'kept.env');
      writeFileSync(out, `${line}\n`, { mode: 0o600 });
      runScript(['--out', out, '--runtime-dir', join(dir, 'runtime')], { dir });
      assert.ok(readWithMode(out).text.split('\n').includes(line), `${line} was not kept`);
      rmSync(out);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh writes operator values literally and refuses newlines and single quotes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    runScript(['--out', out, ...smtpFileArgs(dir, SMTP_WITH_DOLLAR)], { dir });
    const { text } = readWithMode(out);
    assert.ok(
      text.split('\n').includes(`SMTP_URL='${SMTP_WITH_DOLLAR}'`),
      'SMTP_URL is not written literally',
    );

    // An SMTP URL comes from a file (one line); the other values from their flags.
    const refused = [
      ['--smtp-url-file', 'smtps://user:pa\nss@smtp.example.com:465', /newline/],
      ['--mail-from', 'Ops\r<ops@example.com>', /newline/],
      ['--smtp-url-file', "smtps://user:it's@smtp.example.com:465", /single quote/],
      ['--auth-host', 'auth.example.com x', /host name/],
      ['--smtp-url-file', 'smtps://user:pass\\@smtp.example.com:465\\', /backslash/],
      ['--mail-from', 'Ops <ops@example.com>\\', /backslash/],
    ];
    for (const [i, [flag, value, message]] of refused.entries()) {
      const fresh = join(dir, `refused-${i}.env`);
      const args = flag === '--smtp-url-file' ? smtpFileArgs(dir, value) : [flag, value];
      const result = spawnScript(['--out', fresh, ...args], { dir });
      assert.equal(result.status, 2, `${flag} was accepted`);
      assert.match(result.stderr, message);
      assert.equal(result.stderr.includes(value), false, `${flag} value was echoed`);
      assert.equal(existsSync(fresh), false, `${flag}: a file was written`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh refuses hosts outside bos.techrida.com unless --allow-any-host is passed', () => {
  // The Caddyfile sends HSTS with includeSubDomains for a year: on the apex it would pin every techrida.com name.
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const refused = [
      ['--entry-host', 'techrida.com'],
      ['--auth-host', 'evilbos.techrida.com'],
      ['--app-host', 'app.bos.techrida.com.evil.com'],
      ['--mail-host', 'mail.example.com'],
    ];
    for (const [i, [flag, host]] of refused.entries()) {
      const out = join(dir, `host-${i}.env`);
      const runtime = join(dir, `runtime-${i}`);
      const result = spawnScript(['--out', out, '--runtime-dir', runtime, flag, host], { dir });
      assert.notEqual(result.status, 0, `${flag} ${host} was accepted`);
      assert.match(result.stderr, /must be .* pass --allow-any-host/s);
      assert.equal(existsSync(out), false, `${flag} ${host}: a file was written`);
      assert.equal(existsSync(runtime), false, `${flag} ${host}: a runtime dir was created`);
    }

    // A host already in the .env counts too.
    const existing = join(dir, 'existing.env');
    writeFileSync(existing, 'ENTRY_HOST=techrida.com\n', { mode: 0o600 });
    const kept = spawnScript(['--out', existing, '--runtime-dir', join(dir, 'runtime-e')], { dir });
    assert.notEqual(kept.status, 0, 'ENTRY_HOST=techrida.com in the .env was accepted');
    assert.equal(readWithMode(existing).text, 'ENTRY_HOST=techrida.com\n');

    const override = join(dir, 'override.env');
    runScript(
      [
        '--out',
        override,
        '--runtime-dir',
        join(dir, 'runtime-o'),
        '--entry-host',
        'techrida.com',
        '--allow-any-host',
      ],
      { dir },
    );
    assert.equal(parseEnv(readWithMode(override).text).ENTRY_HOST, 'techrida.com');

    // The defaults and an upper-case spelling of an allowed name pass.
    runScript(
      [
        '--out',
        join(dir, 'ok.env'),
        '--runtime-dir',
        join(dir, 'runtime-ok'),
        '--api-host',
        'API.bos.techrida.com',
      ],
      { dir },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh reads SMTP_URL from a file or stdin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const urlFile = join(dir, 'smtp-url');
    writeFileSync(urlFile, `${SMTP_WITH_DOLLAR}\r\n`, { mode: 0o600 });
    const fromFile = join(dir, 'file.env');
    const fileRun = spawnScript(['--out', fromFile, '--smtp-url-file', urlFile], { dir });
    assert.equal(fileRun.status, 0, `--smtp-url-file failed: ${fileRun.stderr}`);
    assert.ok(
      readWithMode(fromFile).text.split('\n').includes(`SMTP_URL='${SMTP_WITH_DOLLAR}'`),
      'SMTP_URL from the file is not written literally',
    );
    assert.equal(`${fileRun.stdout}${fileRun.stderr}`.includes('p$HOME_ss'), false, 'echoed');
    assert.doesNotMatch(fileRun.stderr, /SMTP_URL is empty/);

    const fromStdin = join(dir, 'stdin.env');
    const stdinRun = spawnSync(
      'bash',
      [
        join(repo, 'infra/scripts/make-prod-env.sh'),
        '--out',
        fromStdin,
        '--smtp-url-file',
        '-',
        ...ZITADEL_SMTP_ARGS,
      ],
      { cwd: repo, env: scriptEnv(dir), encoding: 'utf8', input: `${SMTP_WITH_DOLLAR}\n` },
    );
    assert.equal(stdinRun.status, 0, `--smtp-url-file - failed: ${stdinRun.stderr}`);
    assert.equal(parseEnv(readWithMode(fromStdin).text).SMTP_URL, SMTP_WITH_DOLLAR);

    for (const [i, [content, message]] of [
      ["smtps://user:never-echoed'1@smtp.example.com:465\n", /single quote/],
      ['smtps://user:never-echoed\n2@smtp.example.com:465\n', /newline/],
    ].entries()) {
      const bad = join(dir, `bad-${i}`);
      writeFileSync(bad, content, { mode: 0o600 });
      const out = join(dir, `bad-${i}.env`);
      const result = spawnScript(['--out', out, '--smtp-url-file', bad], { dir });
      assert.equal(result.status, 2, `${JSON.stringify(content)} was accepted`);
      assert.match(result.stderr, message);
      assert.equal(result.stderr.includes('never-echoed'), false, 'the value was echoed');
      assert.equal(existsSync(out), false);
    }
    const missing = spawnScript(
      ['--out', join(dir, 'missing.env'), '--smtp-url-file', join(dir, 'nope')],
      { dir },
    );
    assert.equal(missing.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("make-prod-env.sh treats an existing SMTP_URL='' as unset: it warns, and a URL given later fills it", () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    writeFileSync(out, "SMTP_URL=''\n", { mode: 0o600 });
    const runtime = join(dir, 'runtime');
    const empty = spawnScript(['--out', out, '--runtime-dir', runtime], { dir });
    assert.equal(empty.status, 0, empty.stderr);
    assert.match(empty.stderr, /SMTP_URL is empty/);

    const urlFile = join(dir, 'smtp-url');
    writeFileSync(urlFile, 'smtps://u:p@smtp.example.com:465\n', { mode: 0o600 });
    runScript(['--out', out, '--runtime-dir', runtime, '--smtp-url-file', urlFile], { dir });
    assert.equal(
      parseEnv(readWithMode(out).text).SMTP_URL,
      'smtps://u:p@smtp.example.com:465',
      "an empty SMTP_URL='' was kept instead of filled",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh refuses --smtp-url: the password would sit in argv and the shell history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const value = 'smtps://argvuser:argvsecret@smtp.example.com:465';
    const out = join(dir, 'argv.env');
    const runtime = join(dir, 'runtime');
    const result = spawnScript(['--out', out, '--runtime-dir', runtime, '--smtp-url', value], {
      dir,
    });
    assert.equal(result.status, 2, '--smtp-url was accepted');
    assert.match(result.stderr, /--smtp-url-file/);
    assert.match(result.stderr, /prompt/);
    for (const part of [value, 'argvsecret']) {
      assert.equal(
        `${result.stdout}${result.stderr}`.includes(part),
        false,
        'the value was echoed',
      );
    }
    assert.equal(existsSync(out), false, 'a file was written');
    assert.equal(existsSync(runtime), false, 'a runtime dir was created');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('make-prod-env.sh refuses --flag=value spellings and stray or unknown arguments without echoing them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    // Only the script's own flag names are ever shown: an unknown flag-shaped argument may be a password.
    const cases = [
      [['--smtp-url=smtps://user:SECRETPW@h:465'], /--smtp-url-file/],
      [
        ['--smtp-url=smtps://user:SECRETPW@h:465', '--mail-from', 'x@example.com'],
        /--smtp-url-file/,
      ],
      [['--bogus=SECRETPW'], /unexpected argument/],
      [['--bogus=SECRETPW', '--mail-from', 'x@example.com'], /unexpected argument/],
      [['--mail-from=SECRETPW'], /--mail-from/],
      [['--smtp-url-file=/tmp/SECRETPW'], /--smtp-url-file/],
      [['smtps://user:SECRETPW@h:465'], /unexpected argument/],
      [['--bogus', 'SECRETPW\nx'], /unexpected argument/],
      [['--SECRETPW-Pass123'], /unexpected argument/],
      [['--mail-from', 'x@example.com', '--SECRETPW-Pass123'], /unexpected argument/],
      [['--SECRETPW-Pass123', 'value'], /unexpected argument/],
      [['-SECRETPW'], /unexpected argument/],
    ];
    for (const [i, [args, message]] of cases.entries()) {
      const out = join(dir, `eq-${i}.env`);
      const result = spawnScript(['--out', out, '--runtime-dir', join(dir, `rt-${i}`), ...args], {
        dir,
      });
      const label = JSON.stringify(args).replaceAll('SECRETPW', '***');
      assert.equal(result.status, 2, `${label} was accepted`);
      assert.match(result.stderr, message, label);
      assert.equal(
        `${result.stdout}${result.stderr}`.includes('SECRETPW'),
        false,
        `${label}: the value was echoed`,
      );
      assert.equal(existsSync(out), false, `${label}: a file was written`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** util-linux `script` gives the child a pseudo-terminal, so a TTY-only branch can run in a test. */
const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;

test(
  'make-prod-env.sh refuses --smtp-url-file - on a terminal, where typing would echo the URL',
  { skip: hasScript ? false : 'util-linux script is not installed' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
    try {
      const out = join(dir, 'tty.env');
      const command = [
        'bash',
        join(repo, 'infra/scripts/make-prod-env.sh'),
        '--out',
        out,
        '--runtime-dir',
        join(dir, 'runtime'),
        '--smtp-url-file',
        '-',
      ]
        .map((a) => `'${a.replaceAll("'", "'\\''")}'`)
        .join(' ');
      // -e: script exits with the child's status. The typed line would arrive only if the script read it.
      const result = spawnSync('script', ['-qec', command, '/dev/null'], {
        cwd: repo,
        env: scriptEnv(dir),
        encoding: 'utf8',
        input: 'smtps://ttyuser:ttysecret@smtp.example.com:465\n',
        timeout: 20_000,
      });
      assert.notEqual(result.status, 0, '--smtp-url-file - on a terminal was accepted');
      assert.match(result.stdout, /hidden prompt/);
      assert.equal(existsSync(out), false, 'a file was written');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('make-prod-env.sh runs from an unpacked release bundle with no git checkout', () => {
  // The bundle mirrors infra/: compose/, scripts/, caddy/ ... at its root, one level above the script, not two.
  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const bundle = join(dir, 'bos-release-v0.0.1');
    mkdirSync(join(bundle, 'scripts'), { recursive: true });
    mkdirSync(join(bundle, 'compose'), { recursive: true });
    writeFileSync(join(bundle, 'compose', 'compose.yaml'), 'services: {}\n');
    const script = join(bundle, 'scripts', 'make-prod-env.sh');
    writeFileSync(script, readFileSync(join(repo, 'infra/scripts/make-prod-env.sh')), {
      mode: 0o755,
    });
    const runBundled = (args) =>
      spawnSync('bash', [script, ...args, ...ZITADEL_SMTP_ARGS], {
        cwd: bundle,
        env: scriptEnv(dir),
        encoding: 'utf8',
      });

    // A runtime dir next to the bundle (its parent is not a checkout) is fine.
    const ok = runBundled(['--out', join(bundle, '.env'), '--runtime-dir', join(dir, 'runtime')]);
    assert.equal(ok.status, 0, `make-prod-env.sh failed from a bundle: ${ok.stderr}`);
    assert.equal(
      parseEnv(readWithMode(join(bundle, '.env')).text).BOS_RUNTIME_DIR,
      realpathSync(join(dir, 'runtime')),
    );
    // The CA hint names the bundle's own copy of export-ca.sh.
    assert.match(ok.stderr, /bash scripts\/export-ca\.sh --out /);

    // Inside the bundle it is refused: a new release replaces the directory, and the secrets would go with it.
    const inside = runBundled([
      '--out',
      join(dir, 'in.env'),
      '--runtime-dir',
      join(bundle, 'runtime'),
    ]);
    assert.equal(inside.status, 2, 'a runtime dir inside the bundle was accepted');
    assert.match(inside.stderr, /inside the release bundle/);
    assert.equal(existsSync(join(bundle, 'runtime')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- pinned networks

/** An IPv4 address as a 32-bit unsigned number, and back. */
const ipv4ToInt = (ip) => {
  const parts = ip.split('.').map(Number);
  assert.equal(parts.length, 4, `${ip} is not an IPv4 address`);
  return parts.reduce((n, p) => n * 256 + p, 0);
};
const intToIpv4 = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

/** The pinned subnet and gateway of a network in compose.prod.yaml; the gateway must be the first host. */
function pinnedNetwork(name) {
  const config = prod.networks?.[name]?.ipam?.config;
  assert.ok(Array.isArray(config) && config.length === 1, `${name} has no pinned ipam config`);
  const [address, bits] = String(config[0].subnet).split('/');
  const size = 2 ** (32 - Number(bits));
  const start = ipv4ToInt(address);
  assert.equal(start % size, 0, `${name} subnet ${config[0].subnet} is not aligned`);
  const gateway = intToIpv4(start + 1);
  assert.equal(config[0].gateway, gateway, `${name} gateway must be the first host`);
  return { subnet: config[0].subnet, start, size, gateway };
}

test('prod pins the edge network and trusts only its gateway (the host edge) as a proxy', () => {
  const { gateway } = pinnedNetwork('edge');
  const expected = `${gateway}/32`;
  assert.equal(
    svc(prod, 'caddy').environment?.CADDY_TRUSTED_PROXIES,
    `\${CADDY_TRUSTED_PROXIES:-${expected}}`,
    'prod CADDY_TRUSTED_PROXIES default',
  );
  // The base file stays unpinned, so dev and CI projects never collide on one subnet.
  assert.equal(base.networks?.edge?.ipam, undefined, 'compose.yaml must not pin edge');
  assert.equal(base.networks?.backend?.ipam, undefined, 'compose.yaml must not pin backend');

  const dir = mkdtempSync(join(tmpdir(), 'bos-prod-env-'));
  try {
    const out = join(dir, '.env');
    runScript(['--out', out, '--runtime-dir', join(dir, 'runtime')], { dir });
    const written = parseEnv(readWithMode(out).text).CADDY_TRUSTED_PROXIES;
    assert.equal(written, expected, 'make-prod-env.sh CADDY_TRUSTED_PROXIES');
    assert.doesNotMatch(written, /^(127\.|::1)/, 'loopback only');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A CIDR as [start, bits]; IPv4 only. */
const parseCidr = (cidr) => {
  const [address, bits] = cidr.split('/');
  return [ipv4ToInt(address), Number(bits ?? 32)];
};
const cidrContains = ([start, bits], ip) => {
  const size = 2 ** (32 - bits);
  return ip >= start && ip < start + size;
};
/** The CIDRs that cover `net` except the single address `ip`. */
const excludeAddress = (net, ip) => {
  if (!cidrContains(net, ip)) return [net];
  const [start, bits] = net;
  if (bits === 32) return [];
  const half = 2 ** (32 - bits - 1);
  return [
    ...excludeAddress([start, bits + 1], ip),
    ...excludeAddress([start + half, bits + 1], ip),
  ];
};
const formatCidr = ([start, bits]) => `${intToIpv4(start)}/${bits}`;

/** The ZITADEL v4.20.8 `start` default (unchanged since v4.20.1) denylist entries outside 172.16.0.0/12 (prod-memory.test.mjs checks them too). */
const DENYLIST_NON_DOCKER = [
  'localhost',
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '::/128',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

test('prod lets ZITADEL reach only api in 172.16.0.0/12: every other container and both gateways are denied', () => {
  const edge = pinnedNetwork('edge');
  const backend = pinnedNetwork('backend');
  assert.equal(base.networks?.backend?.internal, 'true', 'backend stays internal');

  // api has a fixed address on both networks it shares with zitadel-api (Docker DNS may answer either one). Both
  // sit below the network's ip_range, so a dynamically addressed container can never take them first.
  const apiNets = svc(prod, 'api').networks ?? {};
  const apiIps = [];
  for (const [name, net] of [
    ['edge', edge],
    ['backend', backend],
  ]) {
    const address = apiNets[name]?.ipv4_address;
    assert.ok(address, `api has no fixed ipv4_address on ${name}`);
    const ip = ipv4ToInt(address);
    assert.ok(
      cidrContains([net.start, 32 - Math.log2(net.size)], ip),
      `${address} is outside ${name}`,
    );
    const range = prod.networks?.[name]?.ipam?.config?.[0]?.ip_range;
    assert.ok(range, `${name} has no ip_range for dynamic addresses`);
    assert.ok(
      !cidrContains(parseCidr(range), ip),
      `api ${address} is inside ${name} ip_range ${range}`,
    );
    assert.ok(cidrContains([net.start, 32 - Math.log2(net.size)], parseCidr(range)[0]));
    apiIps.push(ip);
  }

  // Expected: the non-Docker defaults plus 172.16.0.0/12 minus exactly api's two /32s.
  let docker = [parseCidr('172.16.0.0/12')];
  for (const ip of apiIps) docker = docker.flatMap((n) => excludeAddress(n, ip));
  const expected = [...DENYLIST_NON_DOCKER, ...docker.map(formatCidr)];

  const value = String(svc(prod, 'zitadel-api').environment?.ZITADEL_HTTPCLIENT_DENYLIST ?? '');
  const m = /^\$\{ZITADEL_HTTPCLIENT_DENYLIST:-([^}]+)\}$/.exec(value);
  assert.ok(m, `zitadel-api ZITADEL_HTTPCLIENT_DENYLIST is ${JSON.stringify(value)}`);
  const entries = m[1].split(',');
  assert.equal(new Set(entries).size, entries.length, 'no duplicate entries');
  assert.deepEqual([...entries].sort(), [...expected].sort());

  const v4 = entries.filter((e) => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(e)).map(parseCidr);
  const denied = (address) => v4.some((n) => cidrContains(n, ipv4ToInt(address)));
  for (const address of [
    edge.gateway,
    backend.gateway,
    '172.30.10.11',
    '172.30.20.11',
    '172.30.20.200',
    '172.17.0.1',
    '172.16.0.1',
    '172.31.255.254',
  ]) {
    assert.ok(denied(address), `${address} is not denied`);
  }
  for (const ip of apiIps) assert.ok(!denied(intToIpv4(ip)), `api ${intToIpv4(ip)} is denied`);
  for (const entry of entries) {
    const address = entry.split('/')[0];
    if (!address.includes(':')) continue;
    assert.doesNotMatch(
      new URL(`http://[${address}]/`).hostname,
      /^\[::ffff:/i,
      `${entry} is an IPv4-mapped prefix`,
    );
  }
});

// ---------------------------------------------------------------- prod without dev content

/** Bind-mount sources and env_file paths of a rendered or parsed service, as strings. */
const hostPaths = (service) =>
  [
    ...(service.volumes ?? [])
      .map((v) => (typeof v === 'string' ? v.split(':')[0] : v.type === 'bind' ? v.source : ''))
      .filter(Boolean),
    ...(service.env_file ?? []).map((e) => (typeof e === 'string' ? e : e.path)),
  ].map(String);

test('base + prod define no dev-only tool, and bootstrap-prod runs its own image without the repo mounted', () => {
  // seed-zitadel (dev personas, .dev mount) and k6 (.dev, perf) live in compose.dev.yaml only.
  for (const name of ['seed-zitadel', 'k6', 'mailpit']) {
    assert.equal(name in (base.services ?? {}), false, `compose.yaml defines ${name}`);
    assert.equal(name in (prod.services ?? {}), false, `compose.prod.yaml defines ${name}`);
  }
  const dev = parseYaml(raw('compose.dev.yaml'));
  for (const name of ['seed-zitadel', 'k6']) {
    assert.deepEqual(dev.services?.[name]?.profiles, ['tools'], `compose.dev.yaml ${name}`);
  }
  const s = svc(prod, 'bootstrap-prod');
  assert.match(String(s.image), /^bos\/seed-zitadel:\$\{BOS_IMAGE_TAG:-dev\}$/);
  assert.equal(s.pull_policy, 'never');
  assert.equal(s.build?.context, '../..');
  assert.equal(s.build?.dockerfile, 'tools/seed-zitadel/Dockerfile');
  assert.equal(s.command, undefined, 'bootstrap-prod relies on the image CMD');
  assert.equal(s.working_dir, undefined);
  assert.match(prodText, /run --rm bootstrap-prod node dist\/bootstrap-prod\.js --finalize/);
  assert.match(
    String(svc(base, 'zitadel-login').image),
    /^bos\/zitadel-login:\$\{BOS_IMAGE_TAG:-dev\}$/,
  );
  // The app services read the seed outputs from the runtime dir in prod, never from a .dev fallback.
  for (const name of ['api', 'worker', 'workspace', 'portal']) {
    const files = svc(prod, name).env_file ?? [];
    assert.ok(files.length > 0, `${name} has no prod env_file override`);
    for (const path of hostPaths(svc(prod, name))) {
      assert.doesNotMatch(path, /\.dev\b/, `${name} reads ${path}`);
    }
    for (const e of files) assert.match(e.path, /\$\{BOS_RUNTIME_DIR:\?/, `${name} ${e.path}`);
  }
});

for (const withEdge of [false, true]) {
  test(
    `base + prod${withEdge ? ' + edge' : ''} with the tools profile renders no .dev, repo-root or perf mount`,
    { skip: hasDockerComposeEarly() ? false : 'docker compose is not installed' },
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'bos-prod-render-'));
      try {
        const out = join(dir, '.env');
        runScript(['--out', out, ...smtpFileArgs(dir, SMTP_WITH_DOLLAR)], { dir });
        const files = [
          'compose.yaml',
          'compose.prod.yaml',
          ...(withEdge ? ['compose.edge.yaml'] : []),
        ];
        const result = spawnSync(
          'docker',
          [
            'compose',
            '--env-file',
            out,
            ...files.flatMap((f) => ['-f', join(repo, 'infra/compose', f)]),
            ...['core', 'app', 'files', 'tools'].flatMap((p) => ['--profile', p]),
            'config',
            '--format',
            'json',
          ],
          { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } },
        );
        // The rendered config holds every secret: never put it in a message.
        assert.equal(result.status, 0, 'docker compose config failed');
        const services = JSON.parse(result.stdout).services;
        for (const name of ['mailpit', 'seed-zitadel', 'k6']) {
          assert.equal(name in services, false, `${name} is in the prod config`);
        }
        const repoRoot = repo.replace(/\/$/, '');
        for (const [name, service] of Object.entries(services)) {
          for (const path of hostPaths(service)) {
            assert.doesNotMatch(path, /(^|\/)\.dev(\/|$)/, `${name} uses ${path}`);
            assert.notEqual(path.replace(/\/$/, ''), repoRoot, `${name} mounts the repo root`);
            assert.doesNotMatch(path, /^.*\/perf(\/|$)/, `${name} mounts ${path}`);
          }
          assert.equal(
            'BOS_DEV_PERSONAS_FILE' in (service.environment ?? {}),
            false,
            `${name} gets dev personas`,
          );
        }
        assert.match(services['bootstrap-prod'].image, /^bos\/seed-zitadel:/);
        assert.match(services['zitadel-login'].image, /^bos\/zitadel-login:/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
}

// ---------------------------------------------------------------- crestiaOS edge overlay

const edgePath = join(repo, 'infra/compose/compose.edge.yaml');

test('compose.edge.yaml puts caddy behind the external crestiaOS edge: no host ports, one trusted proxy', () => {
  assert.ok(existsSync(edgePath), 'infra/compose/compose.edge.yaml is missing');
  const edgeDoc = parseYaml(readFileSync(edgePath, 'utf8'));
  const caddy = svc(edgeDoc, 'caddy');
  assert.deepEqual(caddy.ports, [], 'caddy must publish no host port behind the external edge');
  assert.match(readFileSync(edgePath, 'utf8'), /^ {4}ports: !reset \[\]$/m, 'ports must be reset');
  assert.equal(caddy.environment?.CADDY_TRUSTED_PROXIES, '172.30.0.2/32');
  assert.equal(caddy.environment?.CADDY_TLS, 'internal');
  const [key, attach] =
    Object.entries(caddy.networks ?? {}).find(
      ([k]) => edgeDoc.networks?.[k]?.external === 'true' && edgeDoc.networks?.[k]?.name === 'edge',
    ) ?? [];
  assert.ok(key, 'caddy joins the external network named edge');
  assert.notEqual(key, 'edge', 'the external network needs its own key, not the project edge');
  assert.ok(attach?.aliases?.includes('bos-caddy'), 'alias bos-caddy');
  // The project's own edge network keeps compose's <project>_edge name, so it never clashes with the external one.
  for (const doc of [base, prod, edgeDoc]) {
    assert.equal(doc.networks?.edge?.name, undefined, 'the project edge network must not be named');
  }
  // The pinned project subnets stay clear of the crestiaOS edge subnet 172.30.0.0/24.
  for (const name of ['edge', 'backend']) {
    const { start } = pinnedNetwork(name);
    assert.notEqual(intToIpv4(start).split('.').slice(0, 3).join('.'), '172.30.0', name);
  }
  assert.match(
    prodText,
    /-f infra\/compose\/compose\.prod\.yaml -f infra\/compose\/compose\.edge\.yaml/,
  );
});

const hasDockerCompose =
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

test(
  'compose renders the prod overlay from BOS_RUNTIME_DIR alone, with no .dev path and a literal SMTP_URL',
  { skip: hasDockerCompose ? false : 'docker compose is not installed' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bos-prod-render-'));
    try {
      const out = join(dir, '.env');
      runScript(['--out', out, ...smtpFileArgs(dir, SMTP_WITH_DOLLAR)], { dir });
      // Only BOS_RUNTIME_DIR: the env files must still come from it, not from .dev.
      rewrite(out, readWithMode(out).text.replace(/^BOS_ZITADEL_ENV_DIR=.*\n/m, ''), 0o600);
      const runtime = parseEnv(readWithMode(out).text).BOS_RUNTIME_DIR;
      writeFileSync(join(runtime, 'zitadel.env'), 'BOS_TEST_FROM_ZITADEL_ENV=1\n');
      writeFileSync(join(runtime, 'zitadel-api.env'), 'BOS_TEST_FROM_API_ENV=1\n');
      writeFileSync(join(runtime, 'zitadel-portal.env'), 'BOS_TEST_FROM_PORTAL_ENV=1\n');
      writeFileSync(join(runtime, 'zitadel-workspace.env'), 'BOS_TEST_FROM_WORKSPACE_ENV=1\n');
      writeFileSync(join(runtime, 'caddy-root.crt'), '');

      const result = spawnSync(
        'docker',
        [
          'compose',
          '--env-file',
          out,
          '-f',
          join(repo, 'infra/compose/compose.yaml'),
          '-f',
          join(repo, 'infra/compose/compose.prod.yaml'),
          '--profile',
          '*',
          'config',
          '--format',
          'json',
        ],
        // A scrubbed environment: a BOS_* or SMTP_URL from the caller would override the .env. HOME_ss is set so
        // that an interpolated `$HOME_ss` would show up as EXPANDED instead of vanishing.
        {
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: process.env.HOME, HOME_ss: 'EXPANDED' },
        },
      );
      // The rendered config holds every secret: never put it in a message.
      assert.equal(result.status, 0, 'docker compose config failed');
      const services = JSON.parse(result.stdout).services;
      const marks = {
        api: ['BOS_TEST_FROM_ZITADEL_ENV', 'BOS_TEST_FROM_API_ENV', 'BOS_TEST_FROM_WORKSPACE_ENV'],
        worker: ['BOS_TEST_FROM_ZITADEL_ENV', 'BOS_TEST_FROM_API_ENV'],
        workspace: ['BOS_TEST_FROM_ZITADEL_ENV', 'BOS_TEST_FROM_WORKSPACE_ENV'],
        portal: ['BOS_TEST_FROM_ZITADEL_ENV', 'BOS_TEST_FROM_PORTAL_ENV'],
        'bootstrap-prod': [],
      };
      for (const [name, keys] of Object.entries(marks)) {
        const service = services[name];
        assert.ok(service, `${name} is not rendered`);
        assert.equal(/\.dev\//.test(JSON.stringify(service)), false, `${name} refers to .dev/`);
        for (const key of keys) {
          assert.ok(
            key in (service.environment ?? {}),
            `${name} did not read the runtime dir env file for ${key}`,
          );
        }
      }
      // An OIDC client secret file reaches only its own services (the API's MCP OAuth bridge
      // uses the Workspace client for its token exchange).
      for (const [name, service] of Object.entries(services)) {
        const env = service.environment ?? {};
        if (name !== 'workspace' && name !== 'api') {
          assert.equal('BOS_TEST_FROM_WORKSPACE_ENV' in env, false, name);
        }
        if (name !== 'portal') assert.equal('BOS_TEST_FROM_PORTAL_ENV' in env, false, name);
      }
      for (const name of ['api', 'worker']) {
        // compose escapes a literal `$` as `$$` in its output.
        const smtp = String(services[name].environment.SMTP_URL).replaceAll('$$', '$');
        assert.equal(
          smtp === SMTP_WITH_DOLLAR,
          true,
          `${name} SMTP_URL was not passed through literally`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'base + prod + edge renders caddy with no host ports, the edge proxy trusted, and the bos-caddy alias',
  { skip: hasDockerCompose ? false : 'docker compose is not installed' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bos-prod-render-'));
    try {
      const out = join(dir, '.env');
      runScript(['--out', out, ...smtpFileArgs(dir, SMTP_WITH_DOLLAR)], { dir });
      const result = spawnSync(
        'docker',
        [
          'compose',
          '--env-file',
          out,
          '-f',
          join(repo, 'infra/compose/compose.yaml'),
          '-f',
          join(repo, 'infra/compose/compose.prod.yaml'),
          '-f',
          edgePath,
          '--profile',
          'core',
          'config',
          '--format',
          'json',
        ],
        { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } },
      );
      // The rendered config holds every secret: never put it in a message.
      assert.equal(result.status, 0, 'docker compose config failed');
      const config = JSON.parse(result.stdout);
      const caddy = config.services.caddy;
      assert.deepEqual(caddy.ports ?? [], [], 'caddy publishes a host port');
      assert.equal(caddy.environment.CADDY_TRUSTED_PROXIES, '172.30.0.2/32');
      assert.equal(caddy.environment.CADDY_TLS, 'internal');
      const external = Object.entries(config.networks).find(
        ([, n]) => n.external === true && n.name === 'edge',
      );
      assert.ok(external, 'an external network named edge');
      assert.ok(caddy.networks[external[0]]?.aliases?.includes('bos-caddy'));
      assert.ok('edge' in caddy.networks, 'caddy stays on the project edge network');
      assert.notEqual(
        config.networks.edge.name,
        'edge',
        'the project edge network is not named edge',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// ---------------------------------------------------------------- second backup repository (X-G03)

test("postgres, backup-scheduler and restore-drill mount the second pgBackRest repository with repo1's passphrase", () => {
  for (const name of ['postgres', 'backup-scheduler', 'restore-drill']) {
    const service = svc(base, name);
    const repo2Mount =
      name === 'restore-drill'
        ? '${BOS_BACKUP_REPO2_DIR-pgbackrest-repo2}:/var/lib/pgbackrest-repo2:ro'
        : '${BOS_BACKUP_REPO2_DIR-pgbackrest-repo2}:/var/lib/pgbackrest-repo2';
    assert.ok(service.volumes.includes(repo2Mount), `${name} mounts repo2`);
    assert.equal(
      service.environment.PGBACKREST_REPO2_CIPHER_PASS,
      service.environment.PGBACKREST_REPO1_CIPHER_PASS,
      `${name} uses repo1's passphrase`,
    );
  }
  assert.ok('pgbackrest-repo2' in base.volumes, 'the second pgBackRest volume exists');
  assert.ok('files-restic-repo2' in base.volumes, 'the second files volume exists');
});

test('the scheduler mounts the second files repository at /repo2 and names it', () => {
  const scheduler = svc(base, 'backup-scheduler');
  assert.ok(
    scheduler.volumes.includes('${BOS_FILES_REPO2_DIR-files-restic-repo2}:/repo2'),
    'backup-scheduler mounts the second files repository',
  );
  assert.equal(scheduler.environment.RESTIC_REPOSITORY_OFFSITE, '/repo2');
});

test('the repo2 host folders never reach a container environment', () => {
  const forbidden = (key) =>
    key === 'BOS_BACKUP_REPO2_DIR' ||
    key === 'BOS_FILES_REPO2_DIR' ||
    key.startsWith('PGBACKREST_REPO2_PATH');

  for (const [document, compose] of [
    ['base', base],
    ['prod', prod],
  ]) {
    for (const [name, service] of Object.entries(compose.services ?? {})) {
      const environment = service.environment ?? {};
      if (Array.isArray(environment)) {
        for (const entry of environment) {
          const key = String(entry).split('=', 1)[0];
          assert.equal(forbidden(key), false, `${document} ${name} has ${key} in its environment`);
        }
      } else {
        for (const key of Object.keys(environment))
          assert.equal(forbidden(key), false, `${document} ${name} has ${key} in its environment`);
      }
    }
  }
});
