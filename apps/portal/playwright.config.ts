import path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

import { devCaLaunchArgs } from '../workspace/e2e/helpers/dev-ca';

const baseURL = process.env.PORTAL_E2E_BASE_URL;
const workspace = process.env.BOS_E2E_P4_EXIT_WORKSPACE_URL;
const caFile = path.resolve(__dirname, process.env.BOS_E2E_CA_FILE ?? '../../.dev/caddy-root.crt');
// HTTPS request.get() checks also require this CA in Node's trust store (NODE_EXTRA_CA_CERTS).
// Without an explicitly configured stack the fixture-gated specs can still be listed/skipped.
const origins = [
  ...(baseURL ? [baseURL, process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost'] : []),
  ...(process.env.BASE_URL ? [process.env.BASE_URL] : []),
  ...(workspace ? [workspace, process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost'] : []),
];

// GitHub QA (.github/workflows/qa.yml) sets BOS_E2E_RECORD=1: record evidence through the direct reporter
// (.github/qa/qa-report-evidence.mjs), which writes one safe input file per invocation under .dev/qa-report-inputs.
// No HTML report is built.
const record = process.env.BOS_E2E_RECORD === '1';

// Both apps write the same absolute input directory (a checkout path may contain spaces); the reporter names its file.
const evidenceReporter: [string, { outputDir: string }] = [
  path.resolve(__dirname, '../../.github/qa/qa-report-evidence.mjs'),
  { outputDir: path.resolve(__dirname, '../../.dev/qa-report-inputs') },
];
const p7SkipGuard: [string] = [path.resolve(__dirname, '../../.github/qa/p7-skip-guard.mjs')];

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  // Record mode names no `list` reporter: it prints test titles and file paths, which the evidence must not carry.
  // The skip guard runs first: Playwright propagates a reporter's `onEnd` status to the next one, so the evidence
  // reporter must see the guard's `failed` status and record a failed run instead of a misleading `passed` one.
  reporter: record ? [p7SkipGuard, evidenceReporter] : [['list'], p7SkipGuard],
  outputDir: 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    ...(baseURL ? { baseURL } : {}),
    ignoreHTTPSErrors: false,
    // A stuck click, wait or page load fails with the step it was waiting for instead of at the test timeout, where
    // the browser is already closed and no step is named. actionTimeout does not cover navigation.
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    launchOptions: { args: devCaLaunchArgs([...new Set(origins)], caFile) },
  },
});
