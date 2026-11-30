// Policy test (PROD-U2): the production overlay, its bootstrap service and infra/scripts/make-prod-env.sh.
// Run: node --test tools/policy/prod-compose.test.mjs
//
// No dependencies, so it runs before `pnpm install`. The YAML reader below is a copy of the one in
// compose-secrets.test.mjs (same subset: block maps and lists, flow lists, anchors, aliases, comments, block
// scalars); keep the two in step, or move it into a shared module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
      assert.match(
        e.path,
        /^\$\{BOS_ZITADEL_ENV_DIR:-\.\.\/\.\.\/\.dev\}\/zitadel(-api|-portal)?\.env$/,
        name,
      );
    }
  }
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
  assert.equal(env.CADDY_TRUSTED_PROXIES, '${CADDY_TRUSTED_PROXIES:-127.0.0.1/8 ::1/128}');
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
  assert.deepEqual(s.command, ['node', 'tools/seed-zitadel/dist/bootstrap-prod.js']);
  const env = s.environment ?? {};
  assert.equal(env.ZITADEL_INTERNAL_URL, 'http://zitadel-api:8080');
  assert.equal(env.ZITADEL_HOST_HEADER, '${AUTH_HOST:?set AUTH_HOST in .env}');
  assert.equal(env.OIDC_ISSUER, 'https://${AUTH_HOST:?set AUTH_HOST in .env}');
  assert.equal(env.BOS_RUNTIME_DIR, '/runtime');
  assert.equal(String(s.restart), 'no');
  const volumes = (s.volumes ?? []).map(volumeText);
  assert.deepEqual(volumes, [
    '../..:/repo:ro',
    '${BOS_RUNTIME_DIR:?set BOS_RUNTIME_DIR in .env}:/runtime:rw',
    'zitadel-admin:/zitadel/admin:rw',
  ]);
  for (const v of volumes) assert.doesNotMatch(v, /\.dev\b/);
  assert.equal(s.deploy?.resources?.limits?.memory, '256M');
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
  'ZITADEL_MASTERKEY',
  'ZITADEL_ADMIN_PASSWORD',
  'ZITADEL_LOGIN_COOKIE_SECRET',
  'DOCS_LINK_SECRET',
  'FIELD_ENC_KEYS',
  'SESSION_ENC_KEY',
  'PORTAL_SESSION_ENC_KEY',
  'POSTAL_WEBHOOK_SECRET',
];
const REQUIRED_KEYS = [
  ...SECRET_KEYS,
  'ZITADEL_ADMIN_USERNAME',
  'ZITADEL_PAT_EXPIRATION',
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

const parseEnv = (text) =>
  Object.fromEntries(
    text
      .split('\n')
      .map((line) => /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );

const runScript = (args) => {
  const result = spawnSync('bash', [join(repo, 'infra/scripts/make-prod-env.sh'), ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `make-prod-env.sh failed: ${result.stderr}`);
  return `${result.stdout}\n${result.stderr}`;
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
      '--smtp-url',
      'smtps://u:p@smtp.example.com:465',
    ];
    const output = runScript(args);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'runtime')).mode & 0o777, 0o700);
    const env = parseEnv(readFileSync(out, 'utf8'));

    for (const key of REQUIRED_KEYS) assert.ok(key in env, `missing ${key}`);
    for (const key of SECRET_KEYS) {
      assert.ok(env[key].length >= 16, `${key} is empty or short`);
      assert.equal(output.includes(env[key]), false, `${key} value was printed`);
    }
    assert.equal(env.ZITADEL_MASTERKEY.length, 32);
    assert.match(env.ZITADEL_ADMIN_PASSWORD, /^Bos-[0-9a-f]{16}-Aa1#$/);
    assert.match(env.FIELD_ENC_KEYS, /^k1:[A-Za-z0-9+/]{43}=$/);
    assert.match(env.ZITADEL_PAT_EXPIRATION, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
    assert.equal(env.CADDY_TLS, 'internal');
    assert.equal(env.BOS_RUNTIME_DIR, realpathSync(join(dir, 'runtime')));
    assert.equal(env.BOS_ZITADEL_ENV_DIR, env.BOS_RUNTIME_DIR);
    assert.equal(env.BOS_CA_CERT_PATH, `${env.BOS_RUNTIME_DIR}/caddy-root.crt`);
    assert.equal(env.MAIL_FROM, '"Business OS <no-reply@bos.techrida.com>"');
    const keys = Object.keys(env);
    assert.equal(keys.includes('SMTP_ALLOW_PLAINTEXT'), false);
    assert.deepEqual(
      keys.filter((k) => k.startsWith('BOS_DEV_')),
      [],
    );

    // Re-run: nothing changes. Then empty one secret: only that one is refilled.
    const before = readFileSync(out, 'utf8');
    runScript(args);
    assert.equal(readFileSync(out, 'utf8'), before);
    writeFileSync(out, before.replace(/^VALKEY_PASSWORD=.*$/m, 'VALKEY_PASSWORD='), {
      mode: 0o644,
    });
    const refill = runScript(args);
    const after = parseEnv(readFileSync(out, 'utf8'));
    assert.equal(statSync(out).mode & 0o777, 0o600, 'mode is restored on every run');
    assert.notEqual(after.VALKEY_PASSWORD, '');
    assert.equal(refill.includes(after.VALKEY_PASSWORD), false);
    for (const key of SECRET_KEYS.filter((k) => k !== 'VALKEY_PASSWORD')) {
      assert.equal(after[key], env[key], `${key} changed on re-run`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
