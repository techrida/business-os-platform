import path from 'node:path';

import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';

import { devCaLaunchArgs } from './e2e/helpers/dev-ca';

/**
 * Three projects against a stack, one without.
 *
 * - `dev`: do the six personas sign in through the real ZITADEL, and does sign-out end the
 *   session? Runs against the running stack (Caddy, ZITADEL, API, Workspace). The Workspace behind
 *   `BASE_URL` may be `next dev` or the prod-like `app` compose profile; both work.
 * - `p7`: the P7 specs under e2e/p7/<module>/. Same stack and same settings as `dev`.
 * - `phone`, `tablet`: the phone pass (apps/workspace/e2e/p7/platform/phone-daily.spec.ts) at 390 and 834 px on a touch screen.
 * - `firefox-smoke`, `webkit-smoke`: the smoke list (apps/workspace/e2e/p7/platform/browser-smoke.spec.ts) in Firefox and WebKit; report only, run by the qa workflow on release pull requests.
 * - `prod`: is the persona switcher absent from a production build, and is the signed-in shell's
 *   LCP under 1.5 s?
 *   - `BASE_URL` unset: Playwright starts `next start -p 3100` (build first). Enough for the 404
 *     test. The LCP test skips itself: signing in needs ZITADEL's redirect URI, which is
 *     `https://app.localhost`, never `localhost:3100`.
 *   - `BASE_URL=https://app.localhost`: no server is started; both tests run against the `app`
 *     profile, which is a production build behind Caddy.
 *
 * TLS: `ignoreHTTPSErrors` stays false (not in the two smoke projects). Chromium is told to trust Caddy's local CA instead; see
 * e2e/helpers/dev-ca.ts for why this is a pin of the live chain and not of the root file.
 *
 * Traces and the HTML report are off on purpose: Playwright records `fill()` values, and the
 * persona passwords would end up in `test-results/`. The QA workflow records videos, but no raw
 * artifact is uploaded: only the screened evidence bundle is. Failure screenshots are kept (the
 * password field is masked).
 */

const appOrigin = process.env.BASE_URL || undefined;
const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';
const caFile = path.resolve(__dirname, process.env.BOS_E2E_CA_FILE ?? '../../.dev/caddy-root.crt');

const devBaseURL = appOrigin ?? 'https://app.localhost';
const prodBaseURL = appOrigin ?? 'http://localhost:3100';

/** `--project=prod` or `--project prod` (any position), so the dev run never starts a web server. */
function selectedProjects(): string[] {
  const names: string[] = [];
  const argv = process.argv;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg.startsWith('--project=')) names.push(arg.slice('--project='.length));
    else if (arg === '--project' && argv[i + 1] !== undefined) names.push(argv[i + 1] as string);
  }
  // Workers reload this config without CLI arguments; preserve the selected project.
  return names.length > 0 ? names : (process.env.BOS_E2E_PROJECTS ?? '').split(',').filter(Boolean);
}

const selected = selectedProjects();
if (selected.length > 0) process.env.BOS_E2E_PROJECTS = selected.join(',');
const startsProdServer = appOrigin === undefined && selected.includes('prod');

// Pins are only needed for projects that are actually selected, so `e2e:prod` without the stack
// (the CI job) never tries to reach ZITADEL.
const wantsDev =
  selected.length === 0 ||
  selected.includes('dev') ||
  selected.includes('p7') ||
  selected.includes('phone') ||
  selected.includes('tablet') ||
  selected.includes('firefox-smoke') ||
  selected.includes('webkit-smoke');
const wantsHttpsProd = selected.length === 0 || selected.includes('prod');
const tlsOrigins = [
  ...(wantsDev ? [devBaseURL, authOrigin] : []),
  ...(wantsDev && process.env.PORTAL_E2E_BASE_URL ? [process.env.PORTAL_E2E_BASE_URL] : []),
  ...(wantsHttpsProd && prodBaseURL.startsWith('https:') ? [prodBaseURL, authOrigin] : []),
];
const launchArgs = devCaLaunchArgs([...new Set(tlsOrigins)], caFile);

// GitHub QA run (.github/workflows/qa.yml): record evidence through the direct reporter
// (.github/qa/qa-report-evidence.mjs), which writes one safe input file per invocation under .dev/qa-report-inputs.
// No HTML report is built. Traces stay off, because Playwright records fill() values and the persona passwords would
// end up in them.
const record = process.env.BOS_E2E_RECORD === '1';

// Both apps write the same absolute input directory (a checkout path may contain spaces); the reporter names its file.
const evidenceReporter: [string, { outputDir: string }] = [
  path.resolve(__dirname, '../../.github/qa/qa-report-evidence.mjs'),
  { outputDir: path.resolve(__dirname, '../../.dev/qa-report-inputs') },
];

const common: NonNullable<PlaywrightTestConfig['use']> = {
  ...devices['Desktop Chrome'],
  ignoreHTTPSErrors: false,
  // A stuck click, wait or page load fails here with the step it was waiting for, instead of running into the test
  // timeout (five minutes on the long journeys) with no step named. Navigation needs its own limit: actionTimeout does
  // not cover goto, reload, waitForURL or waitForLoadState. At the test timeout Playwright closes the test's browser
  // contexts first, so a spec's `finally { context.close() }` throws and its error is the only one reported.
  actionTimeout: 60_000,
  navigationTimeout: 60_000,
  trace: 'off',
  video: record ? 'on' : 'off',
  screenshot: 'only-on-failure',
  launchOptions: { args: launchArgs },
};

// Firefox and WebKit smoke (X-G12): report only, on release pull requests. Not `common`: its launch arguments are
// Chromium flags (the dev CA pin of e2e/helpers/dev-ca.ts), which the other engines do not take. They cannot be
// pinned to the dev CA that way, so they accept the local certificate; the Chromium projects keep proving TLS.
const smokeCommon: NonNullable<PlaywrightTestConfig['use']> = {
  ignoreHTTPSErrors: true,
  actionTimeout: 60_000,
  navigationTimeout: 60_000,
  trace: 'off',
  video: record ? 'on' : 'off',
  screenshot: 'only-on-failure',
};

// Fails the run when a P7 test was skipped (.github/qa/p7-skip-guard.mjs).
const p7SkipGuard: [string] = [path.resolve(__dirname, '../../.github/qa/p7-skip-guard.mjs')];

export default defineConfig({
  testDir: './e2e',
  // One browser at a time: six logins against one ZITADEL are quick, and it keeps failures readable.
  workers: 1,
  fullyParallel: false,
  // No retries: a retry would hide exactly the flakiness this suite exists to expose.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  // Record mode names no `list` reporter: it prints test titles and file paths, which the evidence must not carry.
  // The skip guard runs first: Playwright propagates a reporter's `onEnd` status to the next one, so the evidence
  // reporter must see the guard's `failed` status and record a failed run instead of a misleading `passed` one.
  reporter: record ? [p7SkipGuard, evidenceReporter] : [['list'], p7SkipGuard],
  outputDir: 'test-results',

  projects: [
    {
      name: 'dev',
      // Run platform journeys, the shell regression, and P2/P3/P4 business workflows.
      testMatch: [
        'personas.spec.ts',
        'exit.spec.ts',
        'inbox.spec.ts',
        'overview.spec.ts',
        'p0-shell.spec.ts',
        'p2/*.spec.ts',
        'p3/*.spec.ts',
        'p4/*.spec.ts',
        'p5-*.spec.ts',
        // Repeated timed actions for the release speed gate; they sort after every other dev spec, so run last in a shard.
        'timing/*.spec.ts',
      ],
      use: { ...common, baseURL: devBaseURL },
    },
    {
      // P7 specs: one folder per module, each spec makes its own records and runs in any order.
      name: 'p7',
      testMatch: ['p7/**/*.spec.ts'],
      // The phone pass runs only at phone and tablet width (projects below).
      testIgnore: ['p7/platform/phone-daily.spec.ts'],
      use: { ...common, baseURL: devBaseURL },
    },
    {
      // Phone width on a touch screen (X-M02): the daily actions. Only the phone pass spec runs here.
      name: 'phone',
      testMatch: ['p7/platform/phone-daily.spec.ts'],
      use: {
        ...common,
        baseURL: devBaseURL,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      // Tablet width on a touch screen (X-M02).
      name: 'tablet',
      testMatch: ['p7/platform/phone-daily.spec.ts'],
      use: {
        ...common,
        baseURL: devBaseURL,
        viewport: { width: 834, height: 1112 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      // Firefox engine (X-G12): the smoke list, report only on release pull requests.
      name: 'firefox-smoke',
      testMatch: ['p7/platform/browser-smoke.spec.ts'],
      use: { ...devices['Desktop Firefox'], ...smokeCommon, baseURL: devBaseURL },
    },
    {
      // WebKit engine, the engine of Safari (X-G12): the smoke list, report only on release pull requests.
      name: 'webkit-smoke',
      testMatch: ['p7/platform/browser-smoke.spec.ts'],
      use: { ...devices['Desktop Safari'], ...smokeCommon, baseURL: devBaseURL },
    },
    {
      // The shell's real CSS and components in a hermetic page; needs no stack.
      name: 'ui',
      testMatch: ['ui-harness/*.spec.ts'],
      // Classic scrollbars, as on Windows and most Linux desktops: overlay scrollbars hide the
      // width compensation that scroll locks have to get right.
      use: {
        ...common,
        launchOptions: { ...common.launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] },
      },
    },
    {
      name: 'prod',
      testMatch: ['prod-no-switcher.spec.ts', 'lcp.spec.ts'],
      use: { ...common, baseURL: prodBaseURL },
    },
  ],

  ...(startsProdServer && {
    webServer: {
      // `next build` must have run (the heavy command does it). `/healthz` touches no dependency. The server stops at
      // start without its env (instrumentation.ts), so load the .dev env files first, as .github/qa/up.sh does.
      command: 'pnpm exec next start -p 3100',
      url: 'http://localhost:3100/healthz',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  }),
});
