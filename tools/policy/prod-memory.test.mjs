// Policy test (PROD-U3): the X250 production memory profile and the image tags of compose.yaml + compose.prod.yaml.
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
const RUNNING_PROFILES = new Set(['core', 'files', 'app']);
/** Runs once per deploy, then exits: outside the running sum. */
const ONE_SHOT = new Set(['migrate']);
const CLAMAV_MIN_MIB = 1792;
const TAGGED_IMAGES = ['migrate', 'api', 'worker', 'workspace', 'portal', 'zitadel-login'];

const raw = (name) => readFileSync(new URL(name, composeDir), 'utf8');
const base = parseYaml(raw('compose.yaml'));
const prodText = raw('compose.prod.yaml');
const prod = parseYaml(prodText);

/** compose.yaml with compose.prod.yaml on top, for the fields this test reads. */
function merged(name) {
  const b = base.services?.[name] ?? {};
  const p = prod.services?.[name] ?? {};
  return {
    profiles: p.profiles ?? b.profiles ?? [],
    image: p.image ?? b.image,
    memory: p.deploy?.resources?.limits?.memory ?? b.deploy?.resources?.limits?.memory,
  };
}

const allServices = [
  ...new Set([...Object.keys(base.services ?? {}), ...Object.keys(prod.services ?? {})]),
];
const running = allServices.filter(
  (name) =>
    !ONE_SHOT.has(name) && merged(name).profiles.some((profile) => RUNNING_PROFILES.has(profile)),
);

/** A compose memory value (e.g. 768M, 1.5g, 1792MiB) in MiB. */
function mib(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmg])i?b?$/i.exec(String(value ?? '').trim());
  if (!m) throw new Error(`cannot read memory value ${JSON.stringify(value)}`);
  const factor = { k: 1 / 1024, m: 1, g: 1024 }[m[2].toLowerCase()];
  return Number(m[1]) * factor;
}

const runningTotal = () => running.reduce((sum, name) => sum + mib(merged(name).memory), 0);

// ---------------------------------------------------------------- memory

test('the running prod set is core + files + app without the one-shot migrate', () => {
  for (const name of ['postgres', 'zitadel-api', 'caddy', 'clamav', 'api', 'worker', 'gotenberg']) {
    assert.ok(running.includes(name), `${name} should count as running in prod`);
  }
  for (const name of ['migrate', 'bootstrap-prod', 'seed-zitadel', 'restore-drill', 'prometheus']) {
    assert.ok(!running.includes(name), `${name} should not count as running in prod`);
  }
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

test('the budget table in compose.prod.yaml matches the merged limits', () => {
  const rows = new Map();
  for (const m of prodText.matchAll(/^#\s{3}([a-z][a-z-]+)\s+(core|files|app)\s+(\d+) MiB\b/gm)) {
    rows.set(m[1], Number(m[3]));
  }
  for (const name of running) {
    assert.ok(rows.has(name), `the budget table in compose.prod.yaml has no row for ${name}`);
    assert.equal(rows.get(name), mib(merged(name).memory), `table row for ${name}`);
  }
  const total = /^#\s+core \+ files \+ app\s+(\d+) MiB/m.exec(prodText);
  assert.ok(total, 'the budget table has no core + files + app total');
  assert.equal(Number(total[1]), runningTotal(), 'the table total');
});

test('valkey limits leave room above their maxmemory', () => {
  for (const name of ['valkey', 'valkey-oidc']) {
    const command = (base.services?.[name]?.command ?? []).map(String);
    const at = command.indexOf('--maxmemory');
    assert.ok(at >= 0, `${name} sets no --maxmemory`);
    assert.ok(
      mib(command[at + 1]) < mib(merged(name).memory),
      `${name} maxmemory ${command[at + 1]} is not below its limit ${merged(name).memory}`,
    );
  }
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
