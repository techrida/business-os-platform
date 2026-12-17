// Run: node --test tools/qa-workflow.test.mjs
// The required `qa required` check must report on every pull request, so the pull_request trigger has no filter.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import prettier from 'prettier';

const text = readFileSync(new URL('../.github/workflows/qa.yml', import.meta.url), 'utf8');
const on = text.slice(text.indexOf('\non:'), text.indexOf('\npermissions:'));

test('qa runs on every pull request: no paths or paths-ignore filter on pull_request', () => {
  assert.match(on, /\n {2}pull_request:\s*\n/);
  const afterPr = on.slice(on.indexOf('pull_request:'));
  assert.doesNotMatch(afterPr, /paths(-ignore)?:/);
});

test('the quarantined job stays non-blocking', () => {
  assert.match(text, /continue-on-error: \$\{\{ matrix\.mode == 'quarantined' \}\}/);
});

test('qa required always reports and needs every job; the matrix comes from the change detection', () => {
  assert.match(
    text,
    /qa-required:\n {4}name: qa required\n {4}if: \$\{\{ always\(\) \}\}\n {4}needs: \[changes, fixtures, workspace\]/,
  );
  assert.match(text, /matrix: \$\{\{ fromJSON\(needs\.changes\.outputs\.qa-matrix\) \}\}/);
});

test('ci required always reports and needs every ci job', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(
    ci,
    /ci-required:\n {4}name: ci required\n {4}if: \$\{\{ always\(\) \}\}\n {4}needs: \[changes, checks, secrets, e2e, web, docker, ui, unit-api\]/,
  );
});

test('ci.yml runs the no-stack ui Playwright project when the workspace or everything is affected', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const ui = ci.slice(ci.indexOf('\n  ui:'), ci.indexOf('\n  ci-required:'));
  assert.ok(ci.indexOf('\n  ui:') > 0, 'ci.yml has a ui job');
  assert.match(
    ui,
    /needs: changes\n {4}if: \$\{\{ needs\.changes\.outputs\.full == 'true' \|\| needs\.changes\.outputs\.workspace == 'true' \}\}/,
  );
  assert.match(ui, /playwright install --with-deps chromium/);
  assert.match(ui, /pnpm --filter @bos\/workspace exec playwright test --project=ui\n/);
});

test('the tools tests run from a glob that includes tools/policy, in ci.yml and in tools/gate.sh', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const gate = readFileSync(new URL('./gate.sh', import.meta.url), 'utf8');
  for (const [name, source] of [
    ['ci.yml', ci],
    ['tools/gate.sh', gate],
  ]) {
    const line = source.split('\n').find((l) => l.includes('node --test'));
    assert.ok(line, `${name} has a node --test line`);
    // Quoted, so node (not the shell) expands them: an unmatched pattern is then ignored instead of passed on literally.
    assert.match(line, /"tools\/\*\.test\.mjs"/, name);
    assert.match(line, /"tools\/policy\/\*\.test\.mjs"/, name);
    assert.match(line, /"infra\/\*\.test\.mjs"/, name);
    assert.match(line, /"infra\/scripts\/\*\.test\.mjs"/, name);
    assert.doesNotMatch(line, /tools\/(affected|qa-[a-z-]+|check-public-repo)\.test\.mjs/, name);
  }
});

test('the workspace step runs its shard from a file list; a spec filter falls back to Playwright --shard', () => {
  const step = text.slice(text.indexOf('- name: Playwright (workspace, dev project)'));
  const run = step.slice(0, step.indexOf('\n      - name:', 10));
  assert.match(run, /LIST: \$\{\{ matrix\.list \}\}/);
  assert.match(run, /mapfile -t targets < "\.\.\/\.\.\/\.github\/qa\/\$LIST\.txt"/);
  assert.match(run, /--shard="\$SHARD"/);
});

test('the portal specs run on the job the matrix marks (or shard 1 of an older base selector)', () => {
  assert.match(
    text,
    /- name: Portal specs[^\n]*\n(?: {8}#[^\n]*\n)* {8}if: \$\{\{ !cancelled\(\) && matrix\.mode == 'specs' && \(matrix\.portal \|\| \(!matrix\.list && matrix\.id == '1'\)\) \}\}/,
  );
});

test('the shard lists are checked after the stack is up (Playwright reads .dev files when it lists) and before any spec', () => {
  const up = text.indexOf('- name: Start shard stack');
  const assign = text.indexOf('- name: Assign the current workspace specs');
  const check = text.indexOf('node .github/qa/spec-counts.mjs --lists');
  assert.ok(up > 0 && up < assign && assign < check);
  assert.match(
    text,
    /if: matrix.mode == 'specs' && matrix.id == '1'\n {8}run: node .github\/qa\/spec-counts.mjs --lists/,
  );
  assert.ok(check < text.indexOf('- name: Playwright (workspace, dev project)'));
});

test('no workflow still talks about three shards', () => {
  assert.doesNotMatch(text, /specs 1\/2\/3|Three shards|1\/3/);
});

test('every image build step in ci.yml is gated on its own image output (or a full run)', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const docker = ci.slice(ci.indexOf('\n  docker:'), ci.indexOf('\n  ci-required:'));
  const steps = docker.split('\n      - ').slice(1);
  const gated = (name, image) => {
    const step = steps.find((s) => s.startsWith(`name: ${name}`));
    assert.ok(step, name);
    assert.match(
      step,
      new RegExp(
        `if: \\$\\{\\{ needs\\.changes\\.outputs\\.full == 'true' \\|\\| needs\\.changes\\.outputs\\.docker-${image} == 'true' \\}\\}`,
      ),
      name,
    );
  };
  gated('Build api image', 'api');
  gated('Build workspace image', 'workspace');
  gated('Check no dev routes in the workspace image', 'workspace');
  gated('Build portal image', 'portal');
  gated('Test Login V2 forms', 'login');
  gated('Build Login V2 image', 'login');
  for (const image of ['api', 'workspace', 'portal', 'login'])
    assert.match(
      ci,
      new RegExp(`docker-${image}: \\$\\{\\{ steps\\.affected\\.outputs\\.docker-${image} \\}\\}`),
    );
});

test('both workflows ask the selector for the same-commit skip, with actions: read on the changes job only', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  for (const [file, source] of [
    ['ci.yml', ci],
    ['qa.yml', text],
  ]) {
    const changes = source.slice(
      source.indexOf('\n  changes:'),
      source.indexOf('\n  workspace:') > 0
        ? source.indexOf('\n  workspace:')
        : source.indexOf('\n  checks:'),
    );
    assert.match(changes, /permissions:\n {6}contents: read\n {6}actions: read/, file);
    assert.match(
      changes,
      /BOS_SKIP_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/,
      file,
    );
    assert.match(changes, new RegExp(`BOS_SKIP_WORKFLOW: ${file.replace('.', '\\.')}`), file);
    assert.equal(
      source.split(/^\s+actions: read$/m).length - 1,
      1,
      `${file}: actions: read only on changes`,
    );
  }
});

test('ci.yml: checks and secrets do not run when the same-commit skip applies', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = (name, next) => ci.slice(ci.indexOf(`\n  ${name}:`), ci.indexOf(`\n  ${next}:`));
  for (const section of [job('checks', 'secrets'), job('secrets', 'e2e')]) {
    assert.match(
      section,
      /needs: changes\n {4}if: \$\{\{ needs\.changes\.outputs\.skip != 'true' \}\}/,
    );
  }
});

test('a pull request runs the selector from its base commit, never its own copy', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  for (const [file, source] of [
    ['ci.yml', ci],
    ['qa.yml', text],
  ]) {
    const use = source.indexOf('- name: Use the selector from the base commit');
    const map = source.indexOf('- name: Map the diff to areas');
    assert.ok(
      use > 0 && use < map,
      `${file}: the base copy is put in place before the selector runs`,
    );
    const step = source.slice(use, map);
    assert.match(step, /if: \$\{\{ github\.event_name == 'pull_request' \}\}/, file);
    assert.match(step, /git show "\$BASE_SHA:tools\/affected\.mjs" > tools\/affected\.mjs/, file);
    assert.match(step, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/, file);
  }
});

test('every checkout in the six workflows drops its token, and dependabot watches the compose images', () => {
  for (const file of ['ci', 'qa', 'codeql', 'dependency-review', 'unit-check', 'train-check']) {
    const source = readFileSync(
      new URL(`../.github/workflows/${file}.yml`, import.meta.url),
      'utf8',
    );
    const checkouts = source.split('- uses: actions/checkout@').slice(1);
    assert.ok(checkouts.length > 0, file);
    for (const rest of checkouts) {
      const step = rest.slice(0, rest.search(/\n\s*\n|\n {6}- /));
      assert.match(step, /persist-credentials: false/, `${file}.yml: ${step.slice(0, 40)}`);
    }
  }
  const dependabot = readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.match(dependabot, /package-ecosystem: docker-compose\n {4}directory: \/infra\/compose/);
});

test('ci.yml checks: format runs first after the install, and a docs-only change skips typecheck and lint only', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const checks = ci.slice(ci.indexOf('\n  checks:'), ci.indexOf('\n  secrets:'));
  const names = [...checks.matchAll(/\n {6}- (?:name|uses): ([^\n]+)/g)].map((m) => m[1]);
  const install = names.findIndex((n) => n.startsWith('Install'));
  assert.equal(names[install + 1], 'Format check');
  const step = (name) => {
    const at = checks.indexOf(`- name: ${name}`);
    return checks.slice(at, checks.indexOf('\n\n', at));
  };
  const docsOnly = /if: \$\{\{ needs\.changes\.outputs\.docs-only != 'true' \}\}/;
  assert.match(step('Typecheck'), docsOnly);
  assert.match(step('Lint (zero warnings allowed)'), docsOnly);
  assert.doesNotMatch(step('Format check'), /\n\s+if:/);
});

test('release and main pull requests run CI, QA and security checks', () => {
  for (const name of ['ci', 'qa', 'codeql', 'dependency-review']) {
    const workflow = readFileSync(
      new URL(`../.github/workflows/${name}.yml`, import.meta.url),
      'utf8',
    );
    assert.match(workflow, /\n {2}pull_request:\n {4}branches: \[main, 'kuu\/release-\*'\]/, name);
  }
});

test('a unit pull request with no flow timings (portal-only specs) passes the report step; the release gate still needs them', () => {
  const stepOf = (name) => {
    const step = text.slice(text.indexOf(`- name: ${name}`));
    return step.slice(0, step.indexOf('\n      - ', 10));
  };
  const report = stepOf('Report combined page and API timings');
  assert.doesNotMatch(report, /exit 1/);
  assert.match(report, /No flow timings in this run/);
  assert.match(report, /exit 0/);
  const gate = stepOf('Gate combined page and API timings');
  assert.match(gate, /no page or API timings were downloaded"; exit 1/);
});

test("timing specs run only on gated runs: QA_TIMING is '1' exactly where the timing gate runs", () => {
  const env = text.slice(text.indexOf('\nenv:\n'), text.indexOf('\njobs:'));
  const step = text.slice(text.indexOf('- name: Gate combined page and API timings'));
  const gateStep = step.slice(0, step.indexOf('\n      - ', 10));
  const ifLine = gateStep.match(/\n\s+if: (.+)\n/)[1];
  const gate = ifLine.replace(/ && needs\.workspace\.result == 'success'$/, '');
  assert.notEqual(gate, ifLine);
  assert.ok(
    env.split('\n').includes(`  QA_TIMING: \${{ ${gate} && '1' || '0' }}`),
    `the workflow env has no QA_TIMING line built from the gate condition: ${gate}`,
  );
});

test('QA_TIMING is set once, at workflow level, so the shard lists and their check agree', () => {
  const start = text.indexOf('\nenv:\n');
  const end = text.indexOf('\njobs:');
  assert.equal(text.split('QA_TIMING:').length - 1, 1);
  const at = text.indexOf('QA_TIMING:');
  assert.ok(start !== -1 && at > start && at < end);
});

test('Phase 5 warms fixtures immediately after either fresh seed path', () => {
  const steps = text.split('      - uses: ./.github/actions/qa-fixtures\n').slice(1);
  // fixtures job, workspace job, and the smoke job's own fresh-seed fallback.
  assert.equal(steps.length, 3);
  for (const [index, condition] of [
    "steps.snapshot.outputs.cache-hit != 'true'",
    "needs.fixtures.result == 'skipped'",
  ].entries()) {
    const step = steps[index].split('\n\n').slice(0, 2).join('\n\n');
    assert.equal(step.split('if: ' + condition).length, 3);
    assert.match(step, /Phase 5 browser fixtures \(p5-01\)/);
    assert.match(step, /BOS_E2E_P5_FIXTURES: '1'/);
    assert.match(step, /--project=dev --workers=1 p5-01-qa-fixtures.spec.ts/);
  }
  // The smoke list needs no Phase 5 documents, so its seed path stops at the browser fixtures.
  assert.doesNotMatch(steps[2], /Phase 5 browser fixtures/);
});

test('Phase 5 runs in order on one worker with scanning restored before UAT', () => {
  const step = text.split('      - name: Phase 5 browser journey')[1].split('\n      - name:')[0];
  const journeyFiles = [...step.matchAll(/p5-(\d+)-[\w-]+\.spec\.ts/g)];
  assert.deepEqual(
    journeyFiles.map((m) => Number(m[1])),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
  const diskFiles = [
    ...readdirSync(new URL('../apps/workspace/e2e/', import.meta.url)).filter((f) =>
      /^p5-.*\.spec\.ts$/.test(f),
    ),
    ...readdirSync(new URL('../apps/portal/e2e/', import.meta.url)).filter((f) =>
      /^p5-.*\.spec\.ts$/.test(f),
    ),
  ].sort();
  assert.deepEqual(journeyFiles.map((m) => m[0]).sort(), diskFiles);
  assert.match(step, /\[\[ \$REPEAT_EACH =~ \^\[1-9\]\[0-9\]\*\$ \]\]/);
  // One reporter path for every pass: the direct reporter names its own file, so no per-pass report directory is set.
  assert.doesNotMatch(step, /BOS_E2E_REPORT_DIR/);
  assert.match(step, /--workers=1 --repeat-each=1/);
  assert.match(step, /for \(\(pass = 1; pass <= REPEAT_EACH; pass\+\+\)\); do/);
  assert.match(
    step,
    /\(\s+trap "bash \.github\/qa\/scan-mode.sh clamav.*" EXIT\s+bash \.github\/qa\/scan-mode.sh off\s+BOS_E2E_P5_SCAN_OFF=1 portal "p5-scan-off-pass-\$pass" p5-10-\S+\s+\)\s+workspace "p5-uat-pass-\$pass" p5-11-/,
  );
  const scanMode = readFileSync(new URL('../.github/qa/scan-mode.sh', import.meta.url), 'utf8');
  // The readiness wait (API and worker health) is shared with up.sh in wait-ready.sh.
  assert.match(scanMode, /bash \.github\/qa\/wait-ready\.sh "\$mode mode"/);
  const waitReady = readFileSync(new URL('../.github/qa/wait-ready.sh', import.meta.url), 'utf8');
  assert.match(waitReady, /WORKER_HEALTH_URL:-http:\/\/127\.0\.0\.1:3339\/health/);
  assert.match(scanMode, /did not exit after SIGKILL/);
});

test('Phase 5 exports its required project and three portal sessions', () => {
  const script = readFileSync(new URL('../.github/qa/export-ids.sh', import.meta.url), 'utf8');
  assert.match(script, /put BOS_E2E_P5 1/);
  assert.match(script, /need BOS_E2E_P5_PROJECT_ID "\$\(p5fid projectId\)"/);
  for (const [key, file] of [
    ['CUSTOMER_USER', 'customer'],
    ['CUSTOMER_ADMIN', 'customer-admin'],
    ['FOREIGN_CUSTOMER', 'foreign-customer'],
  ]) {
    assert.ok(script.includes(`need_file PORTAL_E2E_${key}_STATE "$PWD/.dev/portal-${file}.json"`));
  }
});

test('a rerun keeps the failed attempt’s browser evidence; flow timings stay one set per job', () => {
  const action = (name) =>
    readFileSync(new URL(`../.github/actions/${name}/action.yml`, import.meta.url), 'utf8');
  // A rerun uploads under its own name, so the failed attempt's evidence is still there.
  assert.match(
    action('qa-reports'),
    /name: playwright-\$\{\{ inputs\.lane \}\}-attempt-\$\{\{ github\.run_attempt \}\}\n/,
  );
  // Timings keep one name per job and the rerun replaces them: qa required downloads every qa-timings-* artifact and
  // concatenates them, so a second attempt's samples must never sit beside the first one's.
  const timings = action('qa-timings');
  assert.match(timings, /name: qa-timings-\$\{\{ inputs\.lane \}\}\n/);
  assert.match(timings, /overwrite: true/);
  assert.match(text, /pattern: qa-timings-\*\n/);
  // Later jobs download the fixtures by this exact name.
  assert.match(text, /name: qa-fixtures\n {10}path: \$\{\{ runner\.temp \}\}\/fixtures\.gpg/);
  assert.match(text, /download-artifact@\w+\n(.*\n){0,2} {10}name: qa-fixtures\n/);
});

test('browser evidence is screened before upload: the raw report and test-results are never upload paths', () => {
  const action = readFileSync(
    new URL('../.github/actions/qa-reports/action.yml', import.meta.url),
    'utf8',
  );
  // The report embeds every step title (and so a fill() of a persona password) inside a ZIP a literal grep cannot read.
  assert.match(action, /node \.github\/qa\/qa-report-evidence\.mjs --lane "\$LANE"/);
  assert.match(action, /path: \$\{\{ runner\.temp \}\}\/qa-evidence\//);
  assert.doesNotMatch(action, /apps\/workspace\/playwright-report/);
  assert.doesNotMatch(action, /apps\/workspace\/test-results/);
  assert.doesNotMatch(action, /apps\/portal\/test-results/);
  assert.doesNotMatch(action, /grep -rIlF/);
});

test('qa.yml and its QA actions parse as YAML, not only as text', async () => {
  // A regex assertion passes on a file GitHub cannot parse: a SPEC_FILTER and REPEAT_EACH mapping once shared a line,
  // so the hosted run stopped at the format parser before any job started. Parse the real files instead.
  for (const file of [
    '../.github/workflows/qa.yml',
    '../.github/actions/qa-reports/action.yml',
    '../.github/actions/qa-fixtures/action.yml',
  ]) {
    const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    await assert.doesNotReject(
      () => prettier.format(source, { parser: 'yaml' }),
      `${file} is not valid YAML`,
    );
  }
});

test('record mode writes evidence through the direct reporter and never builds an HTML report', () => {
  for (const file of [
    '../apps/workspace/playwright.config.ts',
    '../apps/portal/playwright.config.ts',
  ]) {
    const config = readFileSync(new URL(file, import.meta.url), 'utf8');
    // Both apps must write the same absolute input directory; the repository path may contain spaces.
    assert.ok(config.includes("'../../.github/qa/qa-report-evidence.mjs'"), file);
    assert.ok(config.includes("'../../.dev/qa-report-inputs'"), file);
    assert.match(config, /const evidenceReporter: \[string, \{ outputDir: string \}\]/, file);
    assert.match(
      config,
      /record\s*\?\s*\[p7SkipGuard, evidenceReporter\]\s*:\s*\[\['list'\], p7SkipGuard\]/,
      file,
    );
    assert.match(config, /const p7SkipGuard: \[string\] =/, file);
    assert.doesNotMatch(config, /'html'/, file);
    assert.doesNotMatch(config, /outputFolder/, file);
    assert.doesNotMatch(config, /BOS_E2E_REPORT_DIR/, file);
  }
});

test('every Playwright run records its evidence: BOS_E2E_RECORD is set once, for the whole workflow', () => {
  const env = text.slice(text.indexOf('\nenv:\n'), text.indexOf('\njobs:'));
  assert.match(env, /^ {2}BOS_E2E_RECORD: '1'$/m);
  // One source of truth: a step-level copy is easy to forget on the fixture, renewal and fallback-seed runs.
  assert.equal(text.split('BOS_E2E_RECORD').length - 1, 1);
  const fixtures = readFileSync(
    new URL('../.github/actions/qa-fixtures/action.yml', import.meta.url),
    'utf8',
  );
  // The composite action inherits the caller job's env, so its document-creation run records too.
  assert.doesNotMatch(fixtures, /BOS_E2E_RECORD:/);
  for (const source of [text, fixtures]) assert.doesNotMatch(source, /BOS_E2E_REPORT_DIR/);
});

test('a gate run may use 14 shards; every other run keeps 10 unless asked', () => {
  assert.ok(
    text.includes(
      "  QA_SHARD_CEILING: ${{ inputs.shard_ceiling || (github.event_name == 'pull_request' && github.base_ref == 'main' && startsWith(github.head_ref, 'kuu/release-') && '14') || '10' }}",
    ),
  );
});

test('the workspace step and the quarantined step run the dev and p7 projects', () => {
  const step = text.slice(text.indexOf('- name: Playwright (workspace, dev project)'));
  const run = step.slice(0, step.indexOf('\n      - name:', 10));
  assert.match(
    run,
    /playwright test --project=dev --project=p7 --project=phone --project=tablet "\$\{shard\[@\]\}"/,
  );
  const quarantined = text.slice(
    text.indexOf('- name: Playwright (quarantined specs, informational)'),
  );
  const quarantinedRun = quarantined.slice(0, quarantined.indexOf('\n      - name:', 10));
  assert.match(quarantinedRun, /playwright test --project=dev --project=p7 --timeout=60000/);
});

test('the Playwright config has the p7 project and trusts the local CA for it', () => {
  const config = readFileSync(
    new URL('../apps/workspace/playwright.config.ts', import.meta.url),
    'utf8',
  );
  assert.ok(config.includes("name: 'p7'"));
  assert.ok(config.includes("testMatch: ['p7/**/*.spec.ts']"));
  assert.ok(config.includes("selected.includes('p7')"));
  const counts = readFileSync(new URL('../.github/qa/spec-counts.mjs', import.meta.url), 'utf8');
  assert.equal(counts.split("'--project=p7'").length - 1, 2);
});

test('the phone and tablet projects run only the phone pass, at 390 and 834 px, on a touch screen', () => {
  const config = readFileSync(
    new URL('../apps/workspace/playwright.config.ts', import.meta.url),
    'utf8',
  );
  const count = (text, needle) => text.split(needle).length - 1;
  assert.ok(config.includes("name: 'phone'"));
  assert.ok(config.includes("name: 'tablet'"));
  assert.ok(config.includes('width: 390'));
  assert.ok(config.includes('width: 834'));
  assert.equal(count(config, "testMatch: ['p7/platform/phone-daily.spec.ts']"), 2);
  assert.equal(count(config, "testIgnore: ['p7/platform/phone-daily.spec.ts']"), 1);
  assert.equal(count(config, 'hasTouch: true'), 2);
  assert.ok(config.includes("selected.includes('phone')"));
  assert.ok(config.includes("selected.includes('tablet')"));
  const counts = readFileSync(new URL('../.github/qa/spec-counts.mjs', import.meta.url), 'utf8');
  assert.equal(count(counts, "'--project=phone'"), 2);
  assert.equal(count(counts, "'--project=tablet'"), 2);
});

test('both Playwright configs load the P7 skip guard, and the portal has no p7 project', () => {
  const workspace = readFileSync(
    new URL('../apps/workspace/playwright.config.ts', import.meta.url),
    'utf8',
  );
  const portal = readFileSync(
    new URL('../apps/portal/playwright.config.ts', import.meta.url),
    'utf8',
  );
  assert.ok(workspace.includes("'../../.github/qa/p7-skip-guard.mjs'"));
  assert.ok(portal.includes("'../../.github/qa/p7-skip-guard.mjs'"));
  assert.equal(workspace.split('p7SkipGuard').length - 1, 3);
  assert.ok(!portal.includes("name: 'p7'"));
  const step = text.slice(text.indexOf('- name: Portal specs'));
  const run = step.slice(0, step.indexOf('\n      - name:', 10));
  assert.ok(!run.includes('--project'));
});

test('ci.yml runs the API tests in unit-api, beside checks, and ci required waits for it', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = ci.slice(ci.indexOf('\n  unit-api:'), ci.indexOf('\n  web:'));
  assert.ok(job.length > 0, 'ci.yml has a unit-api job before web');
  assert.match(
    job,
    /name: unit-api \(api unit and integration tests\)\n {4}needs: changes\n {4}if: \$\{\{ needs\.changes\.outputs\.full == 'true' \|\| needs\.changes\.outputs\.api == 'true' \}\}/,
  );
  assert.match(job, /run: pnpm --filter @bos\/api test\n/);
  assert.match(job, /persist-credentials: false/);
  assert.match(ci, /needs: \[changes, checks, secrets, e2e, web, docker, ui, unit-api\]/);
});

test('ci.yml checks: the unit test step leaves @bos/api to unit-api and @bos/db to e2e', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const checks = ci.slice(ci.indexOf('\n  checks:'), ci.indexOf('\n  secrets:'));
  const unit = checks.slice(checks.indexOf('- name: Unit tests'));
  assert.ok(unit.includes("--filter '!@bos/api' --filter '!@bos/db'"));
  assert.ok(unit.includes("'@bos/api' | '@bos/db') ;;"));
  assert.ok(unit.includes('if [ "${#args[@]}" -eq 0 ]'));
  const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  unit-api:'));
  assert.ok(e2e.includes('pnpm --filter @bos/db test'));
});

test('the QA cache action restores the Next.js build caches of both apps only when the job builds', () => {
  const action = readFileSync(
    new URL('../.github/actions/qa-cache/action.yml', import.meta.url),
    'utf8',
  );
  assert.ok(action.includes('apps/workspace/.next-devtools/cache'));
  assert.ok(action.includes('apps/portal/.next/cache'));
  assert.match(action, /key: qa-next-\$\{\{ runner\.os \}\}-/);
  assert.ok(action.includes("if: steps.next-build.outputs.needed == 'true'"));
  assert.ok(action.includes('.dev/qa-build-revision'));
});

test('third-party QA images are pulled directly, in parallel, with no cached tar', () => {
  const action = readFileSync(
    new URL('../.github/actions/qa-cache/action.yml', import.meta.url),
    'utf8',
  );
  const script = readFileSync(new URL('../.github/qa/vendor-images.sh', import.meta.url), 'utf8');
  assert.ok(!action.includes('qa-vendor'));
  assert.ok(action.includes('run: bash .github/qa/vendor-images.sh pull'));
  assert.ok(script.includes(') &'));
  assert.ok(script.includes('wait "$pid"'));
  assert.ok(!script.includes('docker save'));
  assert.ok(!script.includes('docker load'));
});

/** The body of each job, keyed by its job id: every job key sits at two spaces under `jobs:`. */
function jobs(source) {
  const section = source.slice(source.indexOf('\njobs:') + 1);
  const starts = [...section.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)];
  const result = new Map();
  for (const [i, match] of starts.entries()) {
    const end = i + 1 < starts.length ? starts[i + 1].index : section.length;
    result.set(match[1], section.slice(match.index, end));
  }
  return result;
}

function needsOf(block) {
  const match = block.match(/^ {4}needs: (\[([^\]]*)\]|(\S+))$/m);
  if (!match) return [];
  return (match[2] ?? match[3])
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Every job qa required waits for, directly or through another job. */
function ancestors(all, name) {
  const seen = new Set();
  const visit = (job) => {
    for (const dep of needsOf(all.get(job) ?? '')) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      visit(dep);
    }
  };
  visit(name);
  return seen;
}

test('qa required waits for the blocking jobs only; the smoke job is outside its graph', () => {
  const all = jobs(text);
  assert.deepEqual(needsOf(all.get('qa-required')), ['changes', 'fixtures', 'workspace']);
  assert.deepEqual(needsOf(all.get('workspace-smoke')), ['changes', 'fixtures']);
  assert.ok(!needsOf(all.get('workspace')).includes('workspace-smoke'));
  assert.ok(!ancestors(all, 'qa-required').has('workspace-smoke'));
  const smoke = all.get('workspace-smoke');
  assert.match(smoke, /^ {4}name: qa smoke \$\{\{ matrix\.id \}\}$/m);
  assert.match(smoke, /^ {4}continue-on-error: true$/m);
  assert.ok(!all.get('workspace').includes("matrix.mode == 'smoke'"));
  assert.ok(!all.get('workspace').includes('Install the smoke browser'));
  assert.doesNotMatch(text.slice(text.indexOf('\n  qa-required:')), /smoke/);
});

test('QA_SMOKE follows the release gate condition and the smoke steps run only in the smoke job', () => {
  const stepOf = (name) => {
    const start = text.indexOf(`- name: ${name}`);
    assert.ok(start !== -1, `missing step: ${name}`);
    return text.slice(start).split(/\n {6}- |\n {2}[a-z]/)[0];
  };
  const gateIf = stepOf('Gate combined page and API timings').match(/^\s+if: (.+)$/m)[1];
  const gate = gateIf.replace(/ && needs\.workspace\.result == 'success'$/, '');
  assert.notEqual(gate, gateIf);
  assert.equal(text.split('QA_SMOKE:').length - 1, 1);
  assert.ok(
    stepOf('Balance selected workspace specs')
      .split('\n')
      .includes(
        `          QA_SMOKE: \${{ ((${gate}) || (github.event_name == 'workflow_dispatch' && inputs.browser_smoke)) && '1' || '0' }}`,
      ),
  );
  assert.match(on, /browser_smoke:\n\s+description: .+\n\s+type: boolean\n\s+default: false/);
  const all = jobs(text);
  assert.ok(all.get('changes').includes('qa-smoke: ${{ steps.shards.outputs.smoke }}'));
  const smoke = all.get('workspace-smoke');
  // The job runs only for a selection the shard builder called smoke-worthy; a portal-only selection skips it.
  assert.match(smoke, /needs\.changes\.outputs\.qa-smoke == 'true'/);
  for (const name of ['Install the smoke browser', 'Playwright (other browsers, report only)']) {
    assert.ok(smoke.includes(`- name: ${name}`), name);
    assert.ok(smoke.includes("if: ${{ matrix.mode == 'smoke' }}"), name);
  }
  assert.ok(
    stepOf('Playwright (other browsers, report only)').includes(
      'playwright test --project="$PROJECT"',
    ),
  );
  // No smoke sample may enter the blocking timing gate: the smoke job calls no qa-timings action.
  assert.ok(!smoke.includes('qa-timings'));
  const workspace = all.get('workspace');
  const timingsAt = workspace.indexOf('- uses: ./.github/actions/qa-timings');
  const timingStep = workspace.slice(timingsAt, workspace.indexOf('\n      - ', timingsAt + 10));
  assert.match(timingStep, /^ {8}if: github\.event_name == 'pull_request'$/m);
});
