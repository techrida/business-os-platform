// Policy test (PROD-U3, X-G08): the X250 production memory profile, the image tags and the container hardening of compose.yaml + compose.prod.yaml.
// Run: node --test tools/policy/prod-memory.test.mjs
//
// No dependencies, so it runs before `pnpm install`. The YAML reader below is a copy of the one in
// prod-compose.test.mjs and compose-secrets.test.mjs (same subset); keep the three in step, or move it into a shared
// module.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const composeDir = new URL('../../infra/compose/', import.meta.url);
const clamdConf = new URL('../../infra/clamav/clamd.conf', import.meta.url);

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

/** The X250 budget: 7.4 GiB of RAM minus about 1.5 GiB for the OS and the host edge. */
const BUDGET_MIB = 5632;
/** Profiles that stay up in production. tools and obs are one-shot or optional. */
const RUNNING_PROFILES = ['core', 'files', 'app'];
/** Runs once per deploy, then exits: outside the running sum. */
const ONE_SHOT = new Set(['migrate']);
const CLAMAV_MIN_MIB = 1792;
const TAGGED_IMAGES = ['migrate', 'api', 'worker', 'workspace', 'portal', 'zitadel-login'];

const raw = (name) => readFileSync(new URL(name, composeDir), 'utf8');
const base = parseYaml(raw('compose.yaml'));
const prodText = raw('compose.prod.yaml');
const prod = parseYaml(prodText);

/**
 * A compose.yaml service with its compose.prod.yaml override on top, for the fields this test reads. Compose unions
 * `profiles` across files; the other fields here are replaced by the override.
 */
function mergeService(b, p) {
  return {
    profiles: [...new Set([...(b.profiles ?? []), ...(p.profiles ?? [])])],
    image: p.image ?? b.image,
    memory: p.deploy?.resources?.limits?.memory ?? b.deploy?.resources?.limits?.memory,
    command: p.command ?? b.command,
  };
}

const merged = (name) => mergeService(base.services?.[name] ?? {}, prod.services?.[name] ?? {});

const allServices = [
  ...new Set([...Object.keys(base.services ?? {}), ...Object.keys(prod.services ?? {})]),
];
const services = Object.fromEntries(allServices.map((name) => [name, merged(name)]));

/**
 * The services `up` keeps running with core + files + app. Compose always starts a service that has no profiles,
 * so those count too.
 */
function runningNames(serviceMap) {
  return Object.entries(serviceMap)
    .filter(
      ([name, svc]) =>
        !ONE_SHOT.has(name) &&
        (svc.profiles.length === 0 ||
          svc.profiles.some((profile) => RUNNING_PROFILES.includes(profile))),
    )
    .map(([name]) => name);
}

/** A compose memory value (e.g. 768M, 1.5g, 1792MiB) in MiB. */
function mib(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmg])i?b?$/i.exec(String(value ?? '').trim());
  if (!m) throw new Error(`cannot read memory value ${JSON.stringify(value)}`);
  const factor = { k: 1 / 1024, m: 1, g: 1024 }[m[2].toLowerCase()];
  return Number(m[1]) * factor;
}

const totalMib = (serviceMap, names) =>
  names.reduce((sum, name) => sum + mib(serviceMap[name].memory), 0);

/** Why a valkey service has no headroom above its --maxmemory, or null when it has. */
function valkeyHeadroomProblem(name, svc) {
  const command = Array.isArray(svc.command) ? svc.command.map(String) : [];
  const at = command.indexOf('--maxmemory');
  if (at < 0) return `${name} sets no --maxmemory`;
  if (mib(command[at + 1]) >= mib(svc.memory)) {
    return `${name} maxmemory ${command[at + 1]} is not below its limit ${svc.memory}`;
  }
  return null;
}

const running = runningNames(services);
const runningTotal = () => totalMib(services, running);

// ---------------------------------------------------------------- memory

test('the running prod set is core + files + app without the one-shot migrate', () => {
  for (const name of ['postgres', 'zitadel-api', 'caddy', 'clamav', 'api', 'worker', 'gotenberg']) {
    assert.ok(running.includes(name), `${name} should count as running in prod`);
  }
  for (const name of ['migrate', 'bootstrap-prod', 'seed-zitadel', 'restore-drill', 'prometheus']) {
    assert.ok(!running.includes(name), `${name} should not count as running in prod`);
  }
});

test('a service without profiles counts as running and can break the budget', () => {
  // Synthetic merged map: a 5600 MiB running set that fits, then one unprofiled 512M service, which compose starts
  // with every `up`.
  const fits = {
    db: { profiles: ['core'], memory: '2016M' },
    scanner: { profiles: ['files'], memory: '1792M' },
    app: { profiles: ['app'], memory: '1792M' },
    migrate: { profiles: ['app'], memory: '256M' },
    tool: { profiles: ['tools'], memory: '512M' },
  };
  assert.deepEqual(runningNames(fits), ['db', 'scanner', 'app']);
  assert.equal(totalMib(fits, runningNames(fits)), 5600);
  assert.ok(totalMib(fits, runningNames(fits)) <= BUDGET_MIB);

  const over = { ...fits, unprofiled: { profiles: [], memory: '512M' } };
  const names = runningNames(over);
  assert.ok(names.includes('unprofiled'), 'an unprofiled service must count as running');
  assert.ok(!names.includes('tool'), 'a tools-only service must not count');
  assert.ok(!names.includes('migrate'), 'the one-shot migrate must not count');
  const total = totalMib(over, names);
  assert.equal(total, 6112);
  assert.ok(total > BUDGET_MIB, 'the unprofiled service pushes the sum over the budget');
});

test('a prod profiles override unions with the base profiles, as compose merges them', () => {
  const svc = mergeService(
    { profiles: ['app'], deploy: { resources: { limits: { memory: '256M' } } } },
    { profiles: ['tools'] },
  );
  assert.deepEqual(svc.profiles, ['app', 'tools']);
  assert.deepEqual(runningNames({ helper: svc }), ['helper'], 'app + tools still runs in prod');
});

test('every running prod service has an explicit memory limit', () => {
  for (const name of running) {
    const { memory } = merged(name);
    assert.ok(memory != null && memory !== '', `${name} has no memory limit`);
    assert.ok(mib(memory) > 0, `${name} memory limit ${memory} is not positive`);
  }
});

test(`running prod memory limits sum to <= ${BUDGET_MIB} MiB (X250 profile)`, () => {
  const total = runningTotal();
  assert.ok(
    total <= BUDGET_MIB,
    `running prod limits sum to ${total} MiB, over the ${BUDGET_MIB} MiB budget: ${running
      .map((name) => `${name}=${merged(name).memory}`)
      .join(', ')}`,
  );
});

test('the budget table in compose.prod.yaml matches the merged limits, profiles and subtotals', () => {
  const rows = new Map();
  for (const m of prodText.matchAll(/^#\s{3}([a-z][a-z-]+)\s+(core|files|app)\s+(\d+) MiB\b/gm)) {
    rows.set(m[1], { profile: m[2], mib: Number(m[3]) });
  }
  for (const name of running) {
    assert.ok(rows.has(name), `the budget table in compose.prod.yaml has no row for ${name}`);
    assert.equal(rows.get(name).mib, mib(merged(name).memory), `table row for ${name}`);
    assert.deepEqual(
      [rows.get(name).profile],
      merged(name).profiles,
      `table profile label for ${name}`,
    );
  }
  for (const [name, row] of rows) {
    assert.ok(
      running.includes(name) || ONE_SHOT.has(name),
      `the budget table lists ${name}, which is not in the running prod set`,
    );
    if (ONE_SHOT.has(name)) {
      assert.equal(row.mib, mib(merged(name).memory), `table row for ${name}`);
      assert.deepEqual([row.profile], merged(name).profiles, `table profile label for ${name}`);
    }
  }
  for (const profile of RUNNING_PROFILES) {
    const subtotal = new RegExp(`^#\\s+${profile} total\\s+(\\d+) MiB`, 'm').exec(prodText);
    assert.ok(subtotal, `the budget table has no ${profile} total`);
    const names = running.filter((name) => merged(name).profiles.includes(profile));
    assert.equal(Number(subtotal[1]), totalMib(services, names), `the ${profile} total`);
  }
  const total = /^#\s+core \+ files \+ app\s+(\d+) MiB/m.exec(prodText);
  assert.ok(total, 'the budget table has no core + files + app total');
  assert.equal(Number(total[1]), runningTotal(), 'the table total');
});

test('valkey limits leave room above their effective maxmemory', () => {
  for (const name of ['valkey', 'valkey-oidc']) {
    assert.equal(valkeyHeadroomProblem(name, merged(name)), null);
  }
});

test('the valkey headroom check reads a prod command override and fails at or above the limit', () => {
  const baseValkey = base.services?.valkey ?? {};
  const prodValkey = prod.services?.valkey ?? {};
  const limit = merged('valkey').memory;
  for (const maxmemory of [limit, `${mib(limit) + 64}M`]) {
    // A prod `command` replaces the base one as a whole, as compose merges it.
    const override = { ...prodValkey, command: ['valkey-server', '--maxmemory', maxmemory] };
    assert.match(
      valkeyHeadroomProblem('valkey', mergeService(baseValkey, override)) ?? '',
      /is not below its limit/,
      `maxmemory ${maxmemory} against limit ${limit}`,
    );
  }
  const noMaxmemory = { ...prodValkey, command: ['valkey-server'] };
  assert.match(
    valkeyHeadroomProblem('valkey', mergeService(baseValkey, noMaxmemory)) ?? '',
    /sets no --maxmemory/,
  );
});

test(`clamav stays in files with >= ${CLAMAV_MIN_MIB} MiB and no concurrent reload`, () => {
  const clamav = merged('clamav');
  assert.deepEqual(clamav.profiles, ['files']);
  assert.ok(running.includes('clamav'), 'clamav must stay in the running prod set');
  assert.ok(
    mib(clamav.memory) >= CLAMAV_MIN_MIB,
    `clamav limit ${clamav.memory} is under ${CLAMAV_MIN_MIB} MiB`,
  );
  const conf = readFileSync(clamdConf, 'utf8');
  const settings = [...conf.matchAll(/^\s*ConcurrentDatabaseReload\s+(\S+)\s*$/gm)].map(
    (m) => m[1],
  );
  assert.deepEqual(settings, ['no'], 'clamd.conf must set ConcurrentDatabaseReload no, once');
});

// ---------------------------------------------------------------- image tags

test('prod app images take their tag from BOS_IMAGE_TAG', () => {
  for (const name of TAGGED_IMAGES) {
    const image = String(merged(name).image ?? '');
    assert.match(
      image,
      /^bos\/[a-z-]+:\$\{BOS_IMAGE_TAG:-[^}]+\}$/,
      `${name} image ${image} does not use \${BOS_IMAGE_TAG:-...}`,
    );
    // The override changes the tag only, never which image runs.
    const baseImage = String(base.services?.[name]?.image ?? '');
    assert.equal(image.split(':')[0], baseImage.split(':')[0], `${name} image repository`);
  }
});

test('prod never pulls the locally built bos/* images', () => {
  for (const name of TAGGED_IMAGES) {
    assert.equal(
      prod.services?.[name]?.pull_policy,
      'never',
      `${name} must set pull_policy: never in compose.prod.yaml`,
    );
  }
});

// ---------------------------------------------------------------- ZITADEL outbound denylist

/** The ZITADEL v4.20.8 `start` default (unchanged since v4.20.1) HTTP client denylist (cmd/defaults.yaml) without 172.16.0.0/12 (Docker backend). */
const ZITADEL_DENYLIST_WITHOUT_DOCKER = [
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

test('zitadel-api sets an outbound denylist that allows only the Docker backend range', () => {
  const value = String(
    prod.services?.['zitadel-api']?.environment?.ZITADEL_HTTPCLIENT_DENYLIST ?? '',
  );
  const m = /^\$\{ZITADEL_HTTPCLIENT_DENYLIST:-([^}]+)\}$/.exec(value);
  assert.ok(m, `zitadel-api ZITADEL_HTTPCLIENT_DENYLIST is ${JSON.stringify(value)}`);
  const ranges = m[1].split(',');
  // 172.16.0.0/12 is narrowed to everything but api's fixed addresses (prod-compose.test.mjs checks that part).
  const nonDocker = ranges.filter((r) => !r.startsWith('172.'));
  assert.deepEqual(
    [...new Set(nonDocker)].sort(),
    [...ZITADEL_DENYLIST_WITHOUT_DOCKER].sort(),
    'outside 172.16.0.0/12 the denylist must be the ZITADEL `start` default',
  );
  assert.equal(nonDocker.length, ZITADEL_DENYLIST_WITHOUT_DOCKER.length, 'no duplicate entries');
  assert.ok(!ranges.includes('172.16.0.0/12'), 'the denylist must allow the Docker backend range');
  for (const range of ranges) {
    assert.ok(
      !isIpv4MappedPrefix(range),
      `${range} is an IPv4-mapped IPv6 prefix, which the denylist must not hold`,
    );
  }
});

/**
 * True for an IPv6 entry inside ::ffff:0:0/96 in any spelling (compressed, written out, dotted, any case). The URL
 * parser normalizes the address first. Go's IPNet.Contains reduces such a prefix to an IPv4 mask, so ::ffff:0:0/96
 * would deny every IPv4 target, api included.
 */
function isIpv4MappedPrefix(range) {
  const address = range.trim().split('/')[0];
  if (!address.includes(':')) return false;
  try {
    return /^\[::ffff:/i.test(new URL(`http://[${address}]/`).hostname);
  } catch {
    return false;
  }
}

test('the IPv4-mapped check catches every spelling of ::ffff:0:0/96', () => {
  for (const spelling of [
    '::ffff:0:0/96',
    '::FFFF:0.0.0.0/96',
    '0:0:0:0:0:ffff:0:0/96',
    '0::ffff:0:0/96',
    ' ::ffff:0:0/96',
  ]) {
    assert.ok(isIpv4MappedPrefix(spelling), spelling);
  }
  for (const other of ['::/128', '::1/128', 'fc00::/7', 'fe80::/10', '10.0.0.0/8', 'localhost']) {
    assert.ok(!isIpv4MappedPrefix(other), other);
  }
});

// ---------------------------------------------------------------- hardening (X-G08)

const repoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const HARDENED_SERVICES = [
  'postgres',
  'backup-scheduler',
  'valkey',
  'valkey-oidc',
  'zitadel-api',
  'zitadel-login',
  'caddy',
  'clamav',
  'migrate',
  'api',
  'worker',
  'workspace',
  'portal',
  'gotenberg',
  'restore-drill',
  'prometheus',
];

/** The only capabilities a service adds back (U3-07); every other service adds none. */
const CAP_ADD = {
  postgres: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'],
  // DAC_OVERRIDE (a Docker default), never DAC_READ_SEARCH: that one opens open_by_handle_at, a known escape.
  // CHOWN and FOWNER: restic restores the uploads' owner and mode (the restore drill runs here).
  'backup-scheduler': ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'],
  // DAC_OVERRIDE: on a restart the entrypoint walks /data as root, and appendonlydir is valkey's with mode 0700.
  valkey: ['CHOWN', 'DAC_OVERRIDE', 'SETGID', 'SETUID'],
  'valkey-oidc': ['CHOWN', 'SETGID', 'SETUID'],
  // KILL (X-C11): the root supervisor stops clamd, which runs as the clamav user, after the idle time. Without it
  // kill answers EPERM, the supervisor takes clamd for dead and clamd is never stopped. Signals stay in the container.
  clamav: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'KILL', 'SETGID', 'SETUID'],
  caddy: ['NET_BIND_SERVICE'],
};

const CADDY_IMAGE = 'bos/caddy:2.11-rl-5625512f';

test('H1 every compose.yaml service drops all capabilities, cannot gain privileges and has a process cap', () => {
  assert.equal(Object.keys(base.services).length, 16, 'a new service needs the hardening too');
  for (const name of HARDENED_SERVICES) {
    const svc = base.services[name];
    assert.ok(svc, `service ${name}`);
    assert.ok(svc.security_opt?.includes('no-new-privileges:true'), `${name} security_opt`);
    assert.deepEqual(svc.cap_drop, ['ALL'], `${name} cap_drop`);
    // The process cap sits next to the memory limit: compose refuses pids_limit on a service with deploy limits.
    const pids = name === 'gotenberg' ? '512' : '256';
    assert.equal(svc.deploy?.resources?.limits?.pids, pids, `${name} deploy.resources.limits.pids`);
    const prodPids = prod.services?.[name]?.deploy?.resources?.limits?.pids;
    assert.ok(prodPids === undefined || prodPids === pids, `${name} prod pids`);
  }
  for (const file of ['compose.yaml', 'compose.prod.yaml', 'compose.dev.yaml']) {
    assert.doesNotMatch(raw(file), /^\s*pids_limit:/m, `${file} uses pids_limit`);
  }
});

test('H2 only the listed services add capabilities, and only the listed ones', () => {
  for (const name of HARDENED_SERVICES) {
    assert.deepEqual(base.services[name].cap_add, CAP_ADD[name], `${name} cap_add`);
  }
  for (const file of [
    'compose.yaml',
    'compose.prod.yaml',
    'compose.edge.yaml',
    'compose.standalone.yaml',
    'compose.dev.yaml',
  ]) {
    const text = raw(file);
    for (const banned of [
      'SYS_ADMIN',
      'NET_ADMIN',
      'NET_RAW',
      'SYS_PTRACE',
      'DAC_READ_SEARCH',
      'privileged:',
    ]) {
      assert.ok(!text.includes(banned), `${file} contains ${banned}`);
    }
    assert.doesNotMatch(text, /cap_add:\s*\[\s*ALL\s*\]/, `${file} adds ALL capabilities`);
  }
});

test('H3 api, worker, workspace and portal run with a read-only root and a /tmp tmpfs', () => {
  for (const name of ['api', 'worker', 'workspace', 'portal']) {
    const svc = base.services[name];
    assert.equal(svc.read_only, 'true', `${name} read_only`);
    assert.ok(svc.tmpfs?.includes('/tmp:size=64m,mode=1777'), `${name} /tmp tmpfs`);
  }
  for (const app of ['workspace', 'portal']) {
    assert.ok(
      base.services[app].tmpfs.includes(`/app/apps/${app}/.next/cache:size=32m,mode=1777`),
      `${app} .next/cache tmpfs`,
    );
  }
});

test('H4 caddy is built from infra/caddy, pinned by tag, and the Dockerfile pins both bases and the rate-limit module', () => {
  const caddy = base.services.caddy;
  assert.equal(caddy.image, CADDY_IMAGE);
  assert.equal(caddy.build?.context, '../caddy');
  const dockerfile = repoFile('infra/caddy/Dockerfile');
  const froms = dockerfile.split('\n').filter((line) => /^FROM\s/.test(line));
  assert.equal(froms.length, 2, 'two FROM lines');
  for (const from of froms) assert.match(from, /@sha256:[0-9a-f]{64}/, from);
  assert.ok(dockerfile.includes('--with github.com/mholt/caddy-ratelimit@v'), 'pinned module');
});

test('H5 caddy passes the three rate-limit settings with the Caddyfile defaults', () => {
  const env = base.services.caddy.environment;
  assert.equal(env.CADDY_LOGIN_RATE_EVENTS, '${CADDY_LOGIN_RATE_EVENTS:-30}');
  assert.equal(env.CADDY_HOOKS_RATE_EVENTS, '${CADDY_HOOKS_RATE_EVENTS:-300}');
  assert.equal(env.CADDY_PUBLIC_RATE_EVENTS, '${CADDY_PUBLIC_RATE_EVENTS:-120}');
});

test('H6 each app container signs in to Valkey as its own user', () => {
  const s = base.services;
  assert.equal(s.api.environment.VALKEY_URL, 'redis://bos-api:${VALKEY_API_PASSWORD}@valkey:6379');
  assert.equal(
    s.worker.environment.VALKEY_URL,
    'redis://bos-worker:${VALKEY_WORKER_PASSWORD}@valkey:6379',
  );
  assert.equal(
    s.workspace.environment.VALKEY_URL,
    'redis://bos-workspace:${VALKEY_WORKSPACE_PASSWORD}@valkey:6379',
  );
  assert.equal(
    s.workspace.environment.OIDC_STATE_VALKEY_URL,
    'redis://bos-workspace:${VALKEY_WORKSPACE_PASSWORD}@valkey-oidc:6379',
  );
  assert.equal(
    s.portal.environment.VALKEY_URL,
    'redis://bos-portal:${VALKEY_PORTAL_PASSWORD}@valkey:6379',
  );
  assert.equal(
    s.portal.environment.OIDC_STATE_VALKEY_URL,
    'redis://bos-portal:${VALKEY_PORTAL_PASSWORD}@valkey-oidc:6379',
  );
  for (const [name, svc] of Object.entries(s)) {
    for (const [key, val] of Object.entries(svc.environment ?? {})) {
      assert.doesNotMatch(String(val), /redis:\/\/:/, `${name} ${key} uses the default user`);
    }
  }
});

test('H7 both Valkey servers start through the script with only the passwords they need', () => {
  const startMount = (svc) =>
    (svc.volumes ?? []).some(
      (v) =>
        typeof v === 'object' &&
        v.type === 'bind' &&
        v.source === '../valkey/valkey-start.sh' &&
        v.target === '/opt/bos/valkey-start.sh' &&
        v.read_only === 'true',
    );
  const valkey = base.services.valkey;
  assert.deepEqual(valkey.command.slice(0, 4), [
    'sh',
    '/opt/bos/valkey-start.sh',
    'main',
    '--maxmemory',
  ]);
  assert.deepEqual(valkey.secrets, [
    'valkey_password',
    'valkey_api_password',
    'valkey_worker_password',
    'valkey_workspace_password',
    'valkey_portal_password',
  ]);
  assert.ok(startMount(valkey), 'valkey mounts valkey-start.sh read-only');
  const oidc = base.services['valkey-oidc'];
  assert.deepEqual(oidc.command.slice(0, 4), [
    'sh',
    '/opt/bos/valkey-start.sh',
    'oidc',
    '--maxmemory',
  ]);
  assert.deepEqual(oidc.secrets, [
    'valkey_password',
    'valkey_workspace_password',
    'valkey_portal_password',
  ]);
  assert.ok(startMount(oidc), 'valkey-oidc mounts valkey-start.sh read-only');
  for (const [name, key] of [
    ['valkey_api_password', 'VALKEY_API_PASSWORD'],
    ['valkey_worker_password', 'VALKEY_WORKER_PASSWORD'],
    ['valkey_workspace_password', 'VALKEY_WORKSPACE_PASSWORD'],
    ['valkey_portal_password', 'VALKEY_PORTAL_PASSWORD'],
  ]) {
    assert.equal(base.secrets?.[name]?.environment, key, `top-level secret ${name}`);
  }
});

test('H8 QA builds and publishes the same Caddy image compose names', () => {
  const image = base.services.caddy.image;
  assert.equal(image, CADDY_IMAGE);
  const registry = repoFile('.github/qa/registry.sh');
  const qaCache = repoFile('.github/actions/qa-cache/action.yml');
  const vendor = repoFile('.github/qa/vendor-images.sh');
  assert.ok(registry.includes(image), 'registry.sh pushes the Caddy image');
  assert.ok(qaCache.includes(image), 'qa-cache builds and saves the Caddy image');
  assert.ok(qaCache.includes("'infra/caddy/**'"), 'qa-cache keys on infra/caddy');
  assert.ok(!vendor.includes('"caddy"'), 'vendor-images.sh no longer pulls stock caddy');
  assert.ok(vendor.includes('== 6 ]]'), 'vendor-images.sh expects six images');
});
