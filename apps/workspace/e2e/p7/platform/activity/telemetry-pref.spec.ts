import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Locator, type Page, type Request, type Response } from '@playwright/test';

import { signInAs } from '../../../helpers/memo-flow';

const CELL = process.env.ACTIVITY_COMPARE_CELL ?? 'workspace-telemetry-pref';
const MODE = process.env.ACTIVITY_COMPARE_MODE ?? 'baseline';
const BLOCK = Number(process.env.ACTIVITY_COMPARE_BLOCK ?? '1');
const VARIANT_ID = process.env.ACTIVITY_VARIANT_ID ?? 'desktop-chromium-lan-pointer-cold';
const VARIANT = {
  engine: process.env.ACTIVITY_ENGINE ?? 'chromium',
  device: process.env.ACTIVITY_DEVICE ?? 'desktop',
  network: process.env.ACTIVITY_NETWORK ?? 'lan',
  input: process.env.ACTIVITY_INPUT ?? 'pointer',
  navigation: process.env.ACTIVITY_NAVIGATION ?? 'cold',
};
const EVIDENCE_FILE = process.env.ACTIVITY_EVIDENCE_FILE;

function assertIsolation(): string {
  const base = process.env.BASE_URL;
  const compare = process.env.ACTIVITY_COMPARE_MODE !== undefined || EVIDENCE_FILE !== undefined;
  if (compare && process.env.ACTIVITY_COMPARE_ISOLATED !== '1') {
    throw new Error('ACTIVITY_COMPARE_ISOLATED=1 is required for the activity pilot');
  }
  if (compare && !base) throw new Error('BASE_URL must be explicitly set to the isolated stack origin');
  const effective = base ?? 'https://app.localhost';
  const parsed = new URL(effective);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!(host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost'))) {
    throw new Error('Activity pilot requires a loopback BASE_URL');
  }
  if (parsed.protocol === 'https:') {
    const ca = process.env.NODE_EXTRA_CA_CERTS;
    if (!ca) throw new Error('NODE_EXTRA_CA_CERTS must point to the isolated stack CA file for HTTPS');
    if (!existsSync(ca) || statSync(ca).size === 0) throw new Error('NODE_EXTRA_CA_CERTS is missing or empty');
  }
  return effective;
}

function appBase(): string {
  return assertIsolation();
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function appendEvidence(record: Record<string, unknown>): void {
  if (!EVIDENCE_FILE) return;
  mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  appendFileSync(EVIDENCE_FILE, `${JSON.stringify(record)}\n`);
}

function commonRecord(flow: string, action: string) {
  return {
    v: 1,
    cell: CELL,
    mode: MODE,
    block: BLOCK,
    surface: 'workspace',
    flow,
    variant: VARIANT_ID,
    engine: VARIANT.engine,
    device: VARIANT.device,
    network: VARIANT.network,
    input: VARIANT.input,
    navigation: VARIANT.navigation,
    action,
    matched: false,
    success: true,
    pageMs: 0,
    requestIds: [] as string[],
    activityRequests: 0,
    activityBytes: 0,
    activityAccepted: 0,
    activityStatuses: [] as number[],
    lossCount: 0,
  };
}

function createTracker(page: Page) {
  const pending = new Map<Request, { kind: 'activity' | 'patch'; start: number; bytes: number; path: string }>();
  let activityRequests = 0;
  let activityBytes = 0;
  let activityAccepted = 0;
  let activityStatuses: number[] = [];
  let lossCount = 0;
  let totalActivityRequests = 0;
  let totalActivityBytes = 0;
  let totalActivityAccepted = 0;
  let totalActivityStatuses: number[] = [];
  let totalLossCount = 0;
  let patch: { elapsed: number; status: number; requestId?: string }[] = [];
  const origin = new URL(appBase()).origin;
  const onRequest = (request: Request) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (url.origin !== origin) return;
    if (request.method() === 'POST' && url.pathname === '/telemetry/activity') {
      let bytes = 0;
      try {
        bytes = request.postDataBuffer()?.byteLength ?? 0;
      } catch {
        bytes = 0;
      }
      pending.set(request, { kind: 'activity', start: performance.now(), bytes, path: url.pathname });
    } else if (request.method() === 'PATCH' && url.pathname === '/api/me/telemetry') {
      pending.set(request, { kind: 'patch', start: performance.now(), bytes: 0, path: url.pathname });
    }
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const info = pending.get(request);
    if (!info) return;
    pending.delete(request);
    const elapsed = performance.now() - info.start;
    if (info.kind === 'activity') {
      activityRequests += 1;
      activityBytes += info.bytes;
      activityStatuses.push(response.status());
      if (response.status() >= 200 && response.status() < 300) activityAccepted += 1;
      else lossCount += 1;
      totalActivityRequests += 1;
      totalActivityBytes += info.bytes;
      totalActivityStatuses.push(response.status());
      if (response.status() >= 200 && response.status() < 300) totalActivityAccepted += 1;
      else totalLossCount += 1;
    } else {
      const id = response.headers()['x-request-id'];
      patch.push({
        elapsed,
        status: response.status(),
        ...(id && /^[A-Za-z0-9-]{8,64}$/.test(id) ? { requestId: id } : {}),
      });
    }
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  return {
    reset() {
      activityRequests = 0;
      activityBytes = 0;
      activityAccepted = 0;
      activityStatuses = [];
      lossCount = 0;
      patch = [];
      pending.clear();
    },
    snapshot() {
      return { activityRequests, activityBytes, activityAccepted, activityStatuses: [...activityStatuses], lossCount };
    },
    lifetime() {
      return {
        activityRequests: totalActivityRequests,
        activityBytes: totalActivityBytes,
        activityAccepted: totalActivityAccepted,
        activityStatuses: [...totalActivityStatuses],
        lossCount: totalLossCount,
      };
    },
    patches() {
      return [...patch];
    },
    dispose() {
      page.off('request', onRequest);
      page.off('response', onResponse);
    },
  };
}

async function openSignedIn(browser: import('@playwright/test').Browser, key: string, browserName: string) {
  if (browserName !== VARIANT.engine) {
    throw new Error(`Variant engine ${VARIANT.engine} does not match browser ${browserName}`);
  }
  const { context, page } = await signInAs(browser, appBase(), key);
  if (VARIANT.device === 'midrange-phone') await page.setViewportSize({ width: 390, height: 844 });
  return { context, page };
}

async function recordBrowser(page: Page, flow: string, firstLoadMs: number): Promise<void> {
  const metrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const initialTransferBytes =
      (nav?.transferSize ?? 0) +
      resources
        .filter((resource) => ['script', 'link', 'css', 'img', 'font'].includes(resource.initiatorType))
        .reduce((total, resource) => total + (resource.transferSize || 0), 0);
    const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
    return {
      initialTransferBytes: Math.round(initialTransferBytes),
      heapBytes: typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : null,
    };
  });
  appendEvidence({
    ...commonRecord(flow, `browser-${randomUUID()}`),
    kind: 'browser',
    matched: false,
    success: true,
    pageMs: round(firstLoadMs),
    firstLoadMs: round(firstLoadMs),
    initialTransferBytes: metrics.initialTransferBytes,
    heapBytes: metrics.heapBytes,
    longTasks: [],
    frameStalls: [],
  });
}

async function finishActivity(page: Page, tracker: ReturnType<typeof createTracker>, flow: string): Promise<void> {
  if (!EVIDENCE_FILE) return;
  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await page.waitForTimeout(500);
  } catch {
    // A page that is already gone has no pending flush to observe.
  }
  const snap = tracker.lifetime();
  appendEvidence({
    ...commonRecord(flow, `activity-${randomUUID()}`),
    kind: 'activity-summary',
    matched: false,
    success: true,
    pageMs: 0,
    activityRequests: snap.activityRequests,
    activityBytes: snap.activityBytes,
    activityAccepted: snap.activityAccepted,
    activityStatuses: snap.activityStatuses,
    lossCount: snap.lossCount,
  });
}

async function toggleAndRecord(page: Page, tracker: ReturnType<typeof createTracker>, checkbox: Locator) {
  tracker.reset();
  const started = performance.now();
  await checkbox.click();
  await expect
    .poll(async () => (await tracker.patches()).some((entry) => entry.status === 200), { timeout: 30_000 })
    .toBe(true);
  const pageMs = performance.now() - started;
  const snap = tracker.snapshot();
  const patch = tracker.patches().find((entry) => entry.status === 200);
  appendEvidence({
    ...commonRecord('telemetry-pref', randomUUID()),
    kind: 'action',
    matched: Boolean(patch),
    success: Boolean(patch),
    pageMs: round(pageMs),
    ...(patch ? { ackMs: round(patch.elapsed) } : {}),
    ...(patch?.requestId ? { requestIds: [patch.requestId] } : {}),
    activityRequests: snap.activityRequests,
    activityBytes: snap.activityBytes,
    activityAccepted: snap.activityAccepted,
    activityStatuses: snap.activityStatuses,
    lossCount: snap.lossCount,
  });
}

test.describe('activity pilot: workspace telemetry preference', () => {
  test('the telemetry opt-in toggle persists both choices and discloses what is never collected', async ({ browser, browserName }) => {
    test.setTimeout(120_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    let initial: boolean | undefined;
    try {
      const started = performance.now();
      const response = await page.goto('/settings/telemetry');
      await page.waitForLoadState('load');
      if (!response || response.status() >= 400) throw new Error(`Telemetry settings answered ${response?.status()}`);
      await recordBrowser(page, 'telemetry-pref', performance.now() - started);
      const checkbox = page.getByRole('checkbox', { name: /Opt in to telemetry/i });
      await expect(checkbox).toBeVisible();
      initial = await checkbox.isChecked();

      await toggleAndRecord(page, tracker, checkbox);
      await expect(checkbox).toBeChecked({ checked: !initial });
      await expect(
        page.getByRole('status').filter({ hasText: initial ? 'Telemetry disabled' : 'Telemetry enabled' }),
      ).toBeVisible();
      await page.reload();
      await expect(checkbox).toBeChecked({ checked: !initial });

      await toggleAndRecord(page, tracker, checkbox);
      await expect(checkbox).toBeChecked({ checked: initial });
      await page.reload();
      await expect(checkbox).toBeChecked({ checked: initial });

      await page.getByText('Learn more about what data is collected').click();
      const disclosure = page.locator('details');
      await expect(disclosure).toContainText('What is never collected');
      await expect(disclosure).toContainText('passwords');
      await expect(disclosure).toContainText('Authorization');
      await expect(disclosure).toContainText('bos_diag');
      await expect(disclosure).not.toContainText('secret-canary-value');
    } finally {
      try {
        const checkbox = page.getByRole('checkbox', { name: /Opt in to telemetry/i });
        if (initial !== undefined && (await checkbox.isVisible()) && (await checkbox.isChecked()) !== initial) {
          await checkbox.click();
          await expect(checkbox).toBeChecked({ checked: initial });
        }
      } catch {
        // Restore is best effort when the test already failed mid-toggle.
      }
      await finishActivity(page, tracker, 'telemetry-pref');
      tracker.dispose();
      await context.close();
    }
  });

  test('telemetry routes refuse wrong-origin and wrong-media requests without accepting a batch', async ({ browser, browserName }) => {
    test.setTimeout(120_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    try {
      const started = performance.now();
      const response = await page.goto('/settings/telemetry');
      await page.waitForLoadState('load');
      if (!response || response.status() >= 400) throw new Error(`Telemetry settings answered ${response?.status()}`);
      await recordBrowser(page, 'route-negative', performance.now() - started);

      const actions = [
        {
          label: 'wrong origin',
          request: () =>
            page.request.post('/telemetry/activity', {
              headers: {
                origin: 'https://evil.example',
                'content-type': 'application/json',
              },
              data: '{}',
            }),
          statuses: [403],
          errors: ['origin_forbidden', 'diagnostics_off'],
        },
        {
          label: 'wrong media type',
          request: () =>
            page.request.post('/telemetry/activity', {
              headers: {
                origin: new URL(appBase()).origin,
                'content-type': 'text/plain',
              },
              data: 'not json',
            }),
          statuses: [403, 415],
          errors: ['diagnostics_off', 'unsupported_media_type'],
        },
      ];
      for (const action of actions) {
        const start = performance.now();
        const res = await action.request();
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        expect(action.statuses, action.label).toContain(res.status());
        expect(action.errors, action.label).toContain(body.error);
        appendEvidence({
          ...commonRecord('route-negative', randomUUID()),
          kind: 'action',
          matched: true,
          success: true,
          pageMs: round(performance.now() - start),
        });
      }
    } finally {
      await context.close();
    }
  });
});
