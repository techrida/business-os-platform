// Run: node --test tools/qa-report-evidence.test.mjs
// The QA blocker: the Playwright HTML report embeds every step title inside a ZIP, so a `fill()` of a seeded persona
// password sat in a base64 blob that the action's literal `grep` could not read. These tests build the report the same
// way Playwright does, show the old screening misses the credential, and prove the published bundle now holds only the
// safe summary and screened PNGs (or fails closed).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import {
  assertSafeBundle,
  buildEvidence,
  extractHtmlReport,
  isUnsafeTest,
  loadNeedles,
  readZip,
} from '../.github/qa/qa-report-evidence.mjs';

// Both literals are on the gitleaks test allowlist: they protect nothing and were never valid anywhere.
const SEED = 'an-integration-test-secret-of-32-plus-chars';
const TOTP = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const script = new URL('../.github/qa/qa-report-evidence.mjs', import.meta.url).pathname;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A ZIP Playwright could have written: one stored entry and one deflated entry, with real CRCs. */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, method } of entries) {
    const body = method === 8 ? deflate(data) : data;
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

function deflate(buffer) {
  return deflateRawSync(buffer);
}

function htmlReport({ report, detailed }) {
  const zip = makeZip([
    { name: 'report.json', data: Buffer.from(JSON.stringify(report)), method: 0 },
    { name: `${detailed.fileId}.json`, data: Buffer.from(JSON.stringify(detailed)), method: 8 },
  ]);
  return `<!DOCTYPE html><html><body><div id="root"></div></body></html><template id="playwrightReportBase64">data:application/zip;base64,${zip.toString('base64')}</template>`;
}

function reportWith({ secretInError = false, traceAttachment = false, authStep = false } = {}) {
  const safe = {
    testId: 'safe-1',
    title: 'a sale is listed',
    projectName: 'dev',
    location: { file: 'e2e/p4/example.spec.ts', line: 5, column: 1 },
    duration: 12,
    outcome: 'unexpected',
  };
  const auth = {
    testId: 'auth-1',
    title: 'persona sign-in and sign-out: accountant',
    projectName: 'dev',
    location: { file: 'e2e/personas.spec.ts', line: 9, column: 1 },
    duration: 30,
    outcome: 'unexpected',
  };
  const report = {
    stats: { expected: 3, unexpected: 2, flaky: 0, skipped: 1, duration: 1234 },
    files: [{ fileId: 'example-1', fileName: 'e2e/p4/example.spec.ts', tests: [safe, auth] }],
  };
  const detailed = {
    fileId: 'example-1',
    fileName: 'e2e/p4/example.spec.ts',
    // The per-file entry keeps the full result, as Playwright's report does: it is where the error and the step titles
    // (the leak vector) live.
    tests: [
      {
        ...safe,
        ok: false,
        results: [
          {
            status: 'failed',
            errors: [
              {
                message: secretInError
                  ? `Expected: 2\nReceived: ${SEED}\n\n  2 | expect(1).toBe(2);`
                  : 'Expected: 2\nReceived: 1\n\n  2 | expect(1).toBe(2);',
              },
            ],
            steps: [
              { title: `locator.fill('${SEED}')`, duration: 1 },
              ...(authStep
                ? [{ title: "page.goto('https://auth.localhost/ui/v2/login')", duration: 1 }]
                : []),
            ],
            attachments: [
              { name: 'screenshot', contentType: 'image/png', path: 'data/safe.png' },
              ...(traceAttachment
                ? [{ name: 'trace', contentType: 'application/zip', path: 'data/trace.zip' }]
                : []),
            ],
          },
        ],
      },
      {
        ...auth,
        ok: false,
        results: [
          {
            status: 'failed',
            errors: [{ message: 'sign-in failed' }],
            attachments: [{ name: 'screenshot', contentType: 'image/png', path: 'data/auth.png' }],
          },
        ],
      },
    ],
  };
  return { report, detailed };
}

/** A throw-away root with the same shape as the checkout a QA job runs in. */
function makeRoot({ report = reportWith(), traceAttachment = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'qa-evidence-'));
  mkdirSync(path.join(root, '.dev'), { recursive: true });
  writeFileSync(
    path.join(root, '.dev/personas.json'),
    JSON.stringify([{ password: SEED, totpSecret: TOTP }]),
  );
  const reportDir = path.join(root, 'apps/workspace/playwright-report');
  mkdirSync(path.join(reportDir, 'data'), { recursive: true });
  writeFileSync(path.join(reportDir, 'index.html'), htmlReport(report));
  writeFileSync(path.join(reportDir, 'data/safe.png'), PNG);
  writeFileSync(path.join(reportDir, 'data/auth.png'), PNG);
  if (traceAttachment) writeFileSync(path.join(reportDir, 'data/trace.zip'), makeZip([]));
  // A raw result folder the old upload took too; it must never be staged.
  mkdirSync(path.join(root, 'apps/workspace/test-results/safe'), { recursive: true });
  writeFileSync(
    path.join(root, 'apps/workspace/test-results/safe/error-context.md'),
    `password ${SEED}`,
  );
  return root;
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

function runCli(root, out, lane = 'specs-1') {
  return spawnSync(process.execPath, [script, '--root', root, '--lane', lane, '--out', out], {
    encoding: 'utf8',
  });
}

test('the old literal grep misses the credential the HTML report embeds', () => {
  const root = makeRoot();
  const reportDir = path.join(root, 'apps/workspace/playwright-report');
  const extracted = extractHtmlReport(readFileSync(path.join(reportDir, 'index.html'), 'utf8'));
  // The credential is in the report the old action uploaded.
  assert.ok(
    JSON.stringify({ report: extracted.report, files: [...extracted.files.values()] }).includes(
      SEED,
    ),
  );
  assert.equal(
    readZip(makeZip([{ name: 'x', data: Buffer.from('y'), method: 0 }]))
      .get('x')
      .toString(),
    'y',
  );

  const needles = path.join(root, 'needles.txt');
  writeFileSync(needles, `${SEED}\n`);
  const grep = spawnSync('grep', ['-rIlF', '-f', needles, reportDir], { encoding: 'utf8' });
  // The old screening calls this a clean report: -I skips the HTML, and even without it the ZIP is compressed.
  assert.equal(grep.status, 1);
  assert.equal(grep.stdout, '');
  rmSync(root, { recursive: true, force: true });
});

test('the published bundle holds safe counts, findings and PNGs, and never the report or a credential', () => {
  const root = makeRoot();
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.counts, {
    runs: 1,
    passed: 3,
    failed: 2,
    flaky: 0,
    skipped: 1,
    total: 6,
  });
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].title, 'a sale is listed');
  assert.equal(summary.failures[0].error, 'Expected: 2\nReceived: 1');
  assert.deepEqual(
    summary.screenshots.map((shot) => shot.file),
    ['screenshots/0-0-a-sale-is-listed.png'],
  );
  assert.ok(summary.withheld.authOrFixtureTests >= 1);
  assert.ok(!JSON.stringify(summary).includes('fill('), 'a step title must never be published');
  assert.ok(!JSON.stringify(summary).includes(SEED));

  const files = filesUnder(out)
    .map((file) => path.relative(out, file).split(path.sep).join('/'))
    .sort();
  assert.deepEqual(files, ['screenshots/0-0-a-sale-is-listed.png', 'summary.json', 'summary.md']);
  for (const file of files)
    assert.ok(!readFileSync(path.join(out, file)).includes(Buffer.from(SEED)));
  // The auth screenshot and the raw test-results copy are withheld.
  assert.ok(
    !existsSync(path.join(out, 'screenshots/0-1-persona-sign-in-and-sign-out-accountant.png')),
  );
  assert.ok(!files.some((file) => file.includes('test-results')));
  rmSync(root, { recursive: true, force: true });
});

test('a fixture lane publishes counts but no screenshots', () => {
  const root = makeRoot();
  renameSync(
    path.join(root, 'apps/workspace/playwright-report'),
    path.join(root, 'apps/workspace/playwright-report-signin'),
  );
  const out = path.join(root, 'out');
  const result = runCli(root, out, 'fixtures');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.counts.total, 6);
  assert.deepEqual(summary.screenshots, []);
  assert.deepEqual(
    filesUnder(out)
      .map((file) => path.basename(file))
      .sort(),
    ['summary.json', 'summary.md'],
  );
  rmSync(root, { recursive: true, force: true });
});

test('every Phase 5 pass and the portal report are counted, and only safe PNGs are copied', () => {
  const root = makeRoot();
  const report = reportWith();
  for (const folder of [
    'apps/workspace/playwright-report/p5-workspace-pass-1',
    'apps/portal/playwright-report',
  ]) {
    const dir = path.join(root, folder);
    mkdirSync(path.join(dir, 'data'), { recursive: true });
    writeFileSync(path.join(dir, 'index.html'), htmlReport(report));
    writeFileSync(path.join(dir, 'data/safe.png'), PNG);
  }
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.runs.length, 3);
  assert.equal(summary.counts.total, 18);
  assert.equal(summary.screenshots.length, 3);
  assert.deepEqual(summary.runs.map((run) => run.source).sort(), [
    'apps/portal/playwright-report/index.html',
    'apps/workspace/playwright-report/index.html',
    'apps/workspace/playwright-report/p5-workspace-pass-1/index.html',
  ]);
  for (const shot of summary.screenshots)
    assert.ok(existsSync(path.join(out, shot.file)), shot.file);
  rmSync(root, { recursive: true, force: true });
});

test('a test that visited the sign-in service keeps its finding but loses its screenshots', () => {
  const root = makeRoot({ report: reportWith({ authStep: true }) });
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.failures.length, 1);
  assert.deepEqual(summary.screenshots, []);
  assert.equal(summary.withheld.authSteps, 1);
  rmSync(root, { recursive: true, force: true });
});

test('a trace or any non-PNG attachment is withheld, never copied', () => {
  const root = makeRoot({ report: reportWith({ traceAttachment: true }), traceAttachment: true });
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.screenshots.length, 1);
  assert.equal(summary.withheld.traces, 1);
  assert.ok(filesUnder(out).every((file) => !file.endsWith('.zip')));
  rmSync(root, { recursive: true, force: true });
});

test('fail closed: a credential in the summary leaves no bundle and fails the job', () => {
  const root = makeRoot({ report: reportWith({ secretInError: true }) });
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::a seeded credential was found/);
  assert.match(result.stdout, /nothing was published/);
  assert.ok(!existsSync(out));
  // The error message must name the file, never repeat the credential.
  assert.ok(!result.stdout.includes(SEED));
  rmSync(root, { recursive: true, force: true });
});

test('fail closed: an unexpected file or a credential already staged is refused', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'qa-bundle-'));
  mkdirSync(path.join(root, 'screenshots'), { recursive: true });
  writeFileSync(path.join(root, 'summary.json'), '{"ok":true}');
  writeFileSync(path.join(root, 'raw.html'), '<html></html>');
  assert.throws(() => assertSafeBundle(root, [SEED]), /unexpected file: raw\.html/);
  rmSync(path.join(root, 'raw.html'));
  writeFileSync(path.join(root, 'summary.md'), `password ${SEED}`);
  assert.throws(() => assertSafeBundle(root, [SEED]), /seeded credential was found in summary\.md/);
  rmSync(root, { recursive: true, force: true });
});

test('screening needs the seeded credential list', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'qa-needles-'));
  assert.throws(() => loadNeedles(path.join(root, 'missing.json')), /credential list is missing/);
  rmSync(root, { recursive: true, force: true });
});

test('auth and fixture tests are classified by file and title', () => {
  assert.ok(isUnsafeTest({ title: 'ordinary', location: { file: 'e2e/personas.spec.ts' } }));
  assert.ok(
    isUnsafeTest({
      title: 'qa fixtures: portal sign-in state',
      location: { file: 'e2e/x.spec.ts' },
    }),
  );
  assert.ok(
    isUnsafeTest({
      title: 'browser smoke: a staff member signs in',
      location: { file: 'e2e/x.spec.ts' },
    }),
  );
  assert.ok(
    !isUnsafeTest({ title: 'a sale is listed', location: { file: 'e2e/p4/example.spec.ts' } }),
  );
  // "personal" must not trip the persona rule.
  assert.ok(
    !isUnsafeTest({ title: 'a personal follow-up is listed', location: { file: 'e2e/x.spec.ts' } }),
  );
});

test('a report without an embedded ZIP is rejected instead of published raw', () => {
  assert.throws(() => extractHtmlReport('<html><body>raw</body></html>'), /no embedded report ZIP/);
  const root = mkdtempSync(path.join(tmpdir(), 'qa-nozip-'));
  mkdirSync(path.join(root, '.dev'), { recursive: true });
  writeFileSync(path.join(root, '.dev/personas.json'), JSON.stringify([{ password: SEED }]));
  mkdirSync(path.join(root, 'apps/workspace/playwright-report'), { recursive: true });
  writeFileSync(path.join(root, 'apps/workspace/playwright-report/index.html'), '<html></html>');
  assert.throws(
    () => buildEvidence({ root, lane: 'specs-1', outDir: path.join(root, 'out') }),
    /no embedded report ZIP/,
  );
  assert.ok(!existsSync(path.join(root, 'out/summary.json')));
  rmSync(root, { recursive: true, force: true });
});
