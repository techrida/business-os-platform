// Run: node --test tools/policy/edge.test.mjs
// U1-02 edge and environment hardening: HSTS, API allow-list mount, SMTP guard, production start command, blank secrets.
// PROD-U1: site hostnames, entry-host redirect, client IP trust, and the root CA export script.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const caddyfile = read('infra/caddy/Caddyfile');
const prod = read('infra/compose/compose.prod.yaml');
const envExample = read('.env.example');

test('the site_tls snippet sets Strict-Transport-Security', () => {
  const snippet = caddyfile.slice(
    caddyfile.indexOf('(site_tls)'),
    caddyfile.indexOf('\n}\n', caddyfile.indexOf('(site_tls)')),
  );
  assert.match(snippet, /header Strict-Transport-Security "max-age=31536000; includeSubDomains"/);
});

test('the API site imports an API allow-list that prod mounts, like auth-restricted.caddy', () => {
  assert.ok(existsSync(new URL('../../infra/caddy/api-restricted.caddy', import.meta.url)));
  assert.match(caddyfile, /import \/etc\/caddy\/api\.d\/\*/);
  assert.match(
    prod,
    /source: \.\.\/caddy\/api-restricted\.caddy\s+target: \/etc\/caddy\/api\.d\/restricted\.caddy\s+read_only: true/,
  );
});

test('the API allow-list answers 404 for everything except the outside callers', () => {
  const restricted = read('infra/caddy/api-restricted.caddy');
  const [denied, handler] = parseCaddyfile(restricted);
  assert.equal(denied.label, '@api_denied');
  assert.equal(denied.lines.length, 1);
  const [negation, matcher, ...paths] = denied.lines[0].split(/\s+/);
  assert.deepEqual([negation, matcher], ['not', 'path']);
  assert.deepEqual(paths.sort(), [
    '/health/live',
    '/v1/files/*',
    '/v1/hooks/postal',
    '/v1/hooks/zitadel',
    '/v1/openapi.json',
    '/v1/public/*',
  ]);
  const [hook] = denied.children;
  assert.equal(denied.children.length, 1);
  assert.equal(hook.label, 'not');
  assert.deepEqual(hook.children, []);
  assert.equal(hook.lines.length, 2);
  assert.equal(hook.lines[0], 'method POST');
  const [directive, pattern] = hook.lines[1].split(/\s+/);
  assert.equal(directive, 'path_regexp');
  const hookPath = new RegExp(pattern);
  const id = '01234567-89ab-4cde-8012-0123456789AB';
  const path = `/v1/integrations/inbound/echo_2/${id}`;
  assert.ok(hookPath.test(path));
  for (const other of [
    `/other${path}`,
    `${path}/extra`,
    '/v1/integrations/inbound/echo_2/',
    `/v1/integrations/inbound//${id}`,
    `/v1/integrations/inbound/echo_2/extra/${id}`,
    '/v1/integrations/inbound/echo_2/invalid-id',
    `/v1/integrations/connections/${id}`,
  ]) {
    assert.equal(hookPath.test(other), false, other);
  }
  assert.deepEqual(handler, { label: 'handle @api_denied', lines: ['respond 404'], children: [] });
});

test('prod requires SMTP_URL for the api and the worker', () => {
  const guard = 'SMTP_URL: ${SMTP_URL:?set SMTP_URL in .env}';
  for (const service of ['api', 'worker']) {
    const start = prod.indexOf(`\n  ${service}:\n`);
    assert.notEqual(start, -1, `${service} service block`);
    const end = prod.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
    const block = prod.slice(start, end === -1 ? undefined : start + 1 + end);
    assert.ok(block.includes(guard), `${service} requires SMTP_URL`);
  }
});

test('the Caddyfile sets no Permissions-Policy, so the workspace header reaches the phone', () => {
  assert.equal(caddyfile.includes('Permissions-Policy'), false);
});

test('the documented prod start command starts ClamAV and names the metrics profile', () => {
  const header = prod.split('\n').slice(0, 6).join('\n');
  assert.match(header, /--profile files/);
  assert.match(header, /--profile obs/);
});

test('the seven secret values in .env.example are blank', () => {
  for (const key of [
    'POSTGRES_PASSWORD',
    'BOS_DB_OWNER_PASSWORD',
    'BOS_DB_APP_PASSWORD',
    'ZITADEL_DB_PASSWORD',
    'ZITADEL_MASTERKEY',
    'ZITADEL_LOGIN_COOKIE_SECRET',
    'ZITADEL_ADMIN_PASSWORD',
  ]) {
    assert.match(envExample, new RegExp(`^${key}=$`, 'm'), `${key} is blank`);
  }
});

test('make-dev-env.sh generates the seven secrets', () => {
  const script = read('infra/scripts/make-dev-env.sh');
  for (const key of [
    'POSTGRES_PASSWORD',
    'BOS_DB_OWNER_PASSWORD',
    'BOS_DB_APP_PASSWORD',
    'ZITADEL_DB_PASSWORD',
    'ZITADEL_MASTERKEY',
    'ZITADEL_LOGIN_COOKIE_SECRET',
    'ZITADEL_ADMIN_PASSWORD',
  ]) {
    assert.match(script, new RegExp(`ensure ${key} `), `${key} is generated`);
  }
});

test('the workspace and portal sites set X-Request-Id, so the browser cannot choose the id the API logs', () => {
  for (const upstream of ['WORKSPACE_UPSTREAM', 'PORTAL_UPSTREAM']) {
    const blocks = caddyfile.split(`reverse_proxy {$${upstream}:`).slice(1);
    assert.equal(blocks.length, 2, upstream);
    for (const block of blocks) {
      assert.match(
        block.slice(0, block.indexOf('import node_upstream')),
        /header_up X-Request-Id \{http\.request\.uuid\}/,
        upstream,
      );
    }
  }
});

test('the workspace and portal sites drop a client-sent X-Bos-Requested-Path', () => {
  for (const upstream of ['WORKSPACE_UPSTREAM', 'PORTAL_UPSTREAM']) {
    const blocks = caddyfile.split(`reverse_proxy {$${upstream}:`).slice(1);
    assert.equal(blocks.length, 2, upstream);
    for (const block of blocks) {
      assert.match(
        block.slice(0, block.indexOf('import node_upstream')),
        /header_up -X-Bos-Requested-Path\n/,
        upstream,
      );
    }
  }
});

/**
 * Caddyfile blocks as a tree, read line by line: a line ending in `{` opens a block labelled by the
 * rest of the line, a line that is only `}` closes it. Comments are dropped. Placeholders such as
 * `{$APP_HOST:app.localhost}` or `{uri}` never end a line, so they are never mistaken for braces.
 */
function parseCaddyfile(text) {
  const root = { label: '', lines: [], children: [] };
  const stack = [root];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*#.*$/, '').trim();
    if (line === '') continue;
    const top = stack.at(-1);
    if (line === '}') {
      stack.pop();
      continue;
    }
    if (line.endsWith('{')) {
      const block = { label: line.slice(0, -1).trim(), lines: [], children: [] };
      top.children.push(block);
      stack.push(block);
      continue;
    }
    top.lines.push(line);
  }
  assert.equal(stack.length, 1, 'balanced braces');
  return root.children;
}

/** Every line inside a block, nested blocks included. */
const allLines = (block) => [...block.lines, ...block.children.flatMap(allLines)];
/** Every nested block whose label matches. */
const findBlocks = (block, re) =>
  block.children.flatMap((c) => [...(re.test(c.label) ? [c] : []), ...findBlocks(c, re)]);

const blocks = parseCaddyfile(caddyfile);
const siteBlocks = blocks.filter((b) => b.label !== '' && !b.label.startsWith('('));

test('the Caddyfile parses into the global options, the snippets and the six sites', () => {
  assert.equal(blocks[0].label, '', 'global options block comes first');
  assert.deepEqual(
    siteBlocks.map((b) => b.label),
    [
      '{$ENTRY_HOST:bos.localhost}',
      '{$AUTH_HOST:auth.localhost}',
      '{$APP_HOST:app.localhost}',
      '{$PORTAL_HOST:portal.localhost}',
      '{$API_HOST:api.localhost}',
      '{$MAIL_HOST:mail.localhost}',
    ],
  );
});

test('no site answers for a bare registrable domain such as techrida.com', () => {
  for (const { label } of siteBlocks) {
    for (const address of label.split(/[\s,]+/).filter(Boolean)) {
      const envDefault = address.match(/^\{\$[A-Z_]+:([^}]+)\}$/);
      assert.ok(envDefault, `${address} is an env var with a default`);
      const host = envDefault[1];
      assert.match(host, /^[a-z0-9-]+\.localhost$/, `${address} defaults to a *.localhost name`);
      assert.notEqual(host, 'techrida.com');
      const labels = host.split('.');
      assert.ok(
        labels.length !== 2 || labels[1] === 'localhost',
        `${address} is not a bare two-label domain`,
      );
    }
  }
  assert.doesNotMatch(caddyfile, /^\s*(https?:\/\/)?techrida\.com\b/m);
});

test('the entry host serves the docs portal and redirects every other path to the workspace host', () => {
  const entry = siteBlocks.find((b) => b.label === '{$ENTRY_HOST:bos.localhost}');
  assert.ok(entry, 'ENTRY_HOST site');
  assert.ok(entry.lines.includes('import site_tls'));
  const matcher = entry.lines.find((line) => line.startsWith('@docs path '));
  assert.ok(matcher, 'the @docs path matcher');
  assert.deepEqual(matcher.split(/\s+/).slice(1), [
    'path',
    '/docs',
    '/docs/*',
    '/api/docs-search',
    '/api/docs-media/*',
    '/api/docs-cms/*',
    '/_next/*',
    '/icon.svg',
    '/demo-shots/*',
    '/mcp',
    '/mcp/*',
    '/llms.txt',
  ]);
  const [docs] = findBlocks(entry, /^handle @docs$/);
  assert.ok(docs, 'the docs handle');
  assert.equal(findBlocks(docs, /^reverse_proxy \{\$DOCS_UPSTREAM:docs:3005\}$/).length, 1);
  // The redirect sits inside the catch-all handle, not at the top of the site: Caddy runs a top-level redir before
  // any handle, which would answer /docs with the redirect too.
  const redirect = 'redir https://{$APP_HOST:app.localhost}{uri} 308';
  assert.equal(
    entry.lines.includes(redirect),
    false,
    'the redirect must not be a site-level directive',
  );
  const [rest] = findBlocks(entry, /^handle$/);
  assert.ok(rest, 'the catch-all handle');
  assert.deepEqual(rest.lines, [redirect]);
});

test('the global servers block trusts only CADDY_TRUSTED_PROXIES, strictly', () => {
  const [servers] = findBlocks(blocks[0], /^servers$/);
  assert.ok(servers, 'servers block');
  assert.deepEqual(servers.lines, [
    'trusted_proxies static {$CADDY_TRUSTED_PROXIES:127.0.0.1/8 ::1/128}',
    'trusted_proxies_strict',
  ]);
});

test('E1 the global options give the rate_limit handler its place', () => {
  assert.ok(blocks[0].lines.includes('order rate_limit before basic_auth'));
});

/** The one `zone <name>` block of a site, with its match lines. */
function zone(site, name) {
  const found = findBlocks(site, new RegExp(`^zone ${name}$`));
  assert.equal(found.length, 1, `one zone ${name}`);
  const [z] = found;
  const [match] = z.children.filter((c) => c.label === 'match');
  assert.ok(match, `zone ${name} match`);
  assert.ok(z.lines.includes('key {client_ip}'), `${name} key`);
  assert.ok(z.lines.includes('window 1m'), `${name} window`);
  return { lines: z.lines, match: match.lines };
}

const site = (label) => {
  const s = siteBlocks.find((b) => b.label === label);
  assert.ok(s, label);
  return s;
};

test('E2 sign-in form posts are limited per client address', () => {
  const z = zone(site('{$AUTH_HOST:auth.localhost}'), 'auth_login');
  assert.ok(z.lines.includes('events {$CADDY_LOGIN_RATE_EVENTS:30}'));
  assert.deepEqual(z.match, ['method POST', 'path /ui/v2/login /ui/v2/login/*']);
});

test('E3 webhooks and the anonymous logo paths are limited per client address', () => {
  const api = site('{$API_HOST:api.localhost}');
  const hooks = zone(api, 'api_hooks');
  assert.deepEqual(hooks.match, ['path /v1/hooks/*']);
  assert.ok(hooks.lines.includes('events {$CADDY_HOOKS_RATE_EVENTS:300}'));
  const pub = zone(api, 'api_public');
  assert.deepEqual(pub.match, ['path /v1/public/*']);
  const app = zone(site('{$APP_HOST:app.localhost}'), 'app_logo');
  const portal = zone(site('{$PORTAL_HOST:portal.localhost}'), 'portal_logo');
  assert.deepEqual(app.match, ['path /brand/logo/*']);
  assert.deepEqual(portal.match, ['path /brand/logo/*']);
  for (const z of [pub, app, portal]) {
    assert.ok(z.lines.includes('events {$CADDY_PUBLIC_RATE_EVENTS:120}'));
  }
});

test('E4 every rate_limit zone name is unique and the dev overlay lifts all three limits', () => {
  const names = findBlocks({ children: blocks }, /^zone /).map((b) => b.label);
  assert.ok(names.length >= 5, 'five zones');
  assert.equal(new Set(names).size, names.length, `duplicate zone in ${names.join(', ')}`);
  const dev = readFileSync(
    new URL('../../infra/compose/compose.dev.yaml', import.meta.url),
    'utf8',
  );
  for (const key of [
    'CADDY_LOGIN_RATE_EVENTS',
    'CADDY_HOOKS_RATE_EVENTS',
    'CADDY_PUBLIC_RATE_EVENTS',
  ]) {
    assert.ok(dev.includes(`${key}: \${${key}:-100000}`), `compose.dev.yaml lifts ${key}`);
  }
});

test('every reverse_proxy sends X-Forwarded-For as {client_ip}', () => {
  const XFF = 'header_up X-Forwarded-For {client_ip}';
  const normalizing = new Set(
    blocks
      .filter((b) => b.label.startsWith('(') && b.lines.includes(XFF))
      .map((b) => b.label.slice(1, -1)),
  );
  assert.ok(normalizing.has('node_upstream'), 'node_upstream');
  assert.ok(normalizing.has('node_upstream_anonymous'), 'node_upstream_anonymous');

  const proxies = siteBlocks.flatMap((b) => findBlocks(b, /^reverse_proxy /));
  assert.equal(proxies.length, 15, 'reverse_proxy blocks with a body');
  const bare = siteBlocks.flatMap(allLines).filter((l) => l.startsWith('reverse_proxy '));
  assert.deepEqual(bare, [], 'no reverse_proxy without a body');
  for (const proxy of proxies) {
    const direct = proxy.lines.includes(XFF);
    const imported = proxy.lines.some((l) => normalizing.has(l.replace(/^import /, '')));
    assert.ok(direct || imported, `${proxy.label} normalizes X-Forwarded-For`);
  }
});

test('export-ca.sh copies the Caddy root CA for any compose project', () => {
  const url = new URL('../../infra/scripts/export-ca.sh', import.meta.url);
  const fd = openSync(url, constants.O_RDONLY);
  let script;
  try {
    assert.notEqual(fstatSync(fd).mode & 0o111, 0, 'export-ca.sh is executable');
    script = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  assert.match(script, /--project \| --out\)/);
  assert.match(script, /project="\$\{COMPOSE_PROJECT_NAME:-bos\}"/);
  assert.match(script, /\.dev\/caddy-root\.crt/);
  assert.match(script, /label=com\.docker\.compose\.project=\$\{project\}/);
  assert.match(script, /label=com\.docker\.compose\.service=caddy/);
  assert.match(script, /src="\/data\/caddy\/pki\/authorities\/local\/root\.crt"/);
  assert.match(script, /^chmod 644 "\$out"$/m);
  assert.doesNotMatch(script, /\.key\b/, 'never touches a private key');
});

// Runs the real script with fake docker, sleep and openssl on PATH. `docker cp` writes `copy` to the
// destination, or fails when `copy` is null.
const runExportCa = (copy) => {
  const dir = mkdtempSync(join(tmpdir(), 'export-ca-'));
  const bin = join(dir, 'bin');
  const out = join(dir, 'out', 'caddy-root.crt');
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  mkdirSync(bin);
  mkdirSync(join(dir, 'out'));
  stub(
    'docker',
    copy === null
      ? 'if [[ "$1" == ps ]]; then echo cid; exit 0; fi; exit 1'
      : `if [[ "$1" == ps ]]; then echo cid; exit 0; fi; printf '%s' '${copy}' > "$3"`,
  );
  stub('sleep', 'exit 0');
  stub('openssl', 'exit 0');
  writeFileSync(out, 'OLD-CERT');
  const script = fileURLToPath(new URL('../../infra/scripts/export-ca.sh', import.meta.url));
  const res = spawnSync('bash', [script, '--project', 'p', '--out', out], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const result = {
    status: res.status,
    cert: readFileSync(out, 'utf8'),
    leftovers: readdirSync(join(dir, 'out')).filter((f) => f !== 'caddy-root.crt'),
  };
  rmSync(dir, { recursive: true, force: true });
  return result;
};

test('export-ca.sh keeps the existing certificate when the copy fails', () => {
  const r = runExportCa(null);
  assert.equal(r.status, 1);
  assert.equal(r.cert, 'OLD-CERT');
  assert.deepEqual(r.leftovers, [], 'the temp file is removed');
});

test('export-ca.sh replaces the certificate only after a non-empty copy', () => {
  assert.equal(runExportCa('').cert, 'OLD-CERT', 'an empty copy never replaces it');
  const r = runExportCa('NEW-CERT');
  assert.equal(r.status, 0);
  assert.equal(r.cert, 'NEW-CERT');
  assert.deepEqual(r.leftovers, []);
});

test('prod answers 404 on the mail host (no mailpit there) while dev keeps proxying to mailpit', () => {
  const mail = siteBlocks.find((b) => b.label === '{$MAIL_HOST:mail.localhost}');
  assert.ok(mail, 'MAIL_HOST site');
  // The prod-only import comes before the proxy, so its 404 wins; dev mounts nothing and keeps the proxy.
  const importAt = mail.lines.indexOf('import /etc/caddy/mail.d/*');
  assert.ok(importAt >= 0, 'the mail site imports /etc/caddy/mail.d/*');
  assert.equal(findBlocks(mail, /^reverse_proxy \{\$MAIL_UPSTREAM:mailpit:8025\}$/).length, 1);

  assert.match(
    prod,
    /source: \.\.\/caddy\/mail-disabled\.caddy\s+target: \/etc\/caddy\/mail\.d\/disabled\.caddy\s+read_only: true/,
  );
  const disabled = read('infra/caddy/mail-disabled.caddy');
  const lines = disabled
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter(Boolean);
  assert.deepEqual(lines, ['respond 404']);
});

test('the prod docs export the internal root CA with export-ca.sh to the path the app containers mount', () => {
  const script = read('infra/scripts/export-ca.sh');
  // The container path the script copies is where Caddy keeps its local CA in the caddy-data volume (/data).
  assert.match(script, /^src="\/data\/caddy\/pki\/authorities\/local\/root\.crt"$/m);
  assert.match(read('infra/compose/compose.yaml'), /- caddy-data:\/data$/m);
  // One stable host path: the runtime dir file that x-prod-ca-mount mounts into api, worker, workspace and portal.
  assert.match(
    prod,
    /source: \$\{BOS_RUNTIME_DIR:\?set BOS_RUNTIME_DIR in \.env\}\/caddy-root\.crt$/m,
  );
  assert.match(
    prod,
    /bash infra\/scripts\/export-ca\.sh --out "\$BOS_RUNTIME_DIR\/caddy-root\.crt"/,
  );
  assert.doesNotMatch(
    prod,
    /docker compose \.\.\. cp caddy:/,
    'the old non-atomic docker compose cp step',
  );
  // make-prod-env.sh points at the same command with the resolved runtime dir: infra/scripts/export-ca.sh in a
  // checkout (scripts/export-ca.sh from a release bundle, checked in prod-compose.test.mjs).
  const makeProdEnv = read('infra/scripts/make-prod-env.sh');
  assert.match(makeProdEnv, /export_ca=infra\/scripts\/export-ca\.sh\n/);
  assert.match(makeProdEnv, /bash \$export_ca --out \$runtime_dir\/caddy-root\.crt/);
});

test('prod caddy carries no mailpit upstream; the mail host answers 404 before any proxy', () => {
  // compose.yaml's caddy has MAIL_UPSTREAM=mailpit:8025 for dev. Prod replaces it, so the release bundle carries no
  // reference to a dev-only service; mail-disabled.caddy answers 404 first, so the value is never dialled.
  const m = /^ {2}caddy:\n(?:^ {4}.*\n|^\s*\n)*/m.exec(prod);
  assert.ok(m, 'compose.prod.yaml has a caddy service');
  const upstream = /^ {6}MAIL_UPSTREAM: *(.*)$/m.exec(m[0]);
  assert.ok(upstream, 'prod caddy sets MAIL_UPSTREAM');
  assert.doesNotMatch(upstream[1], /mailpit/i, 'prod MAIL_UPSTREAM points at mailpit');
});
