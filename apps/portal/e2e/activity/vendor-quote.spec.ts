import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page, type Request, type Response } from '@playwright/test';

import { minimalPdf } from '../../../workspace/e2e/helpers/pdf-fixture';
import { fillDateField } from '../helpers/date-fields';

const CELL = process.env.ACTIVITY_COMPARE_CELL ?? 'portal-vendor-quote';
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

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the portal activity pilot`);
  return value;
}

function assertIsolation(base: string): void {
  const parsed = new URL(base);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!(host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost'))) {
    throw new Error('Portal activity pilot requires a loopback PORTAL_E2E_BASE_URL');
  }
  if (process.env.ACTIVITY_COMPARE_MODE !== undefined || EVIDENCE_FILE !== undefined) {
    if (process.env.ACTIVITY_COMPARE_ISOLATED !== '1') throw new Error('ACTIVITY_COMPARE_ISOLATED=1 is required');
  }
  if (parsed.protocol === 'https:') {
    const ca = process.env.NODE_EXTRA_CA_CERTS;
    if (!ca) throw new Error('NODE_EXTRA_CA_CERTS must point to the isolated stack CA file for HTTPS');
    if (!existsSync(ca) || statSync(ca).size === 0) throw new Error('NODE_EXTRA_CA_CERTS is missing or empty');
  }
}

const BASE_URL = process.env.PORTAL_E2E_BASE_URL ?? '';
const STORAGE_STATE = process.env.PORTAL_E2E_VENDOR_STATE;
const RFQ_ID = process.env.PORTAL_E2E_VENDOR_RFQ_ID ?? '';

test.use({
  ...(BASE_URL ? { baseURL: BASE_URL } : {}),
  ...(STORAGE_STATE ? { storageState: STORAGE_STATE } : {}),
  ...(VARIANT.device === 'midrange-phone'
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : {}),
});

test.beforeEach(() => {
  const base = required('PORTAL_E2E_BASE_URL');
  required('PORTAL_E2E_VENDOR_STATE');
  required('PORTAL_E2E_VENDOR_RFQ_ID');
  assertIsolation(base);
});

const PDF = {
  name: 'quotation.pdf',
  mimeType: 'application/pdf',
  buffer: minimalPdf('Activity pilot vendor quotation'),
};
const NETWORK_PROFILES: Record<string, { latency: number; down: number; up: number }> = {
  '10-1-40ms': { latency: 40, down: Math.floor((10 * 1024 * 1024) / 8), up: Math.floor((1 * 1024 * 1024) / 8) },
  '1.6-0.256-150ms': { latency: 150, down: Math.floor((1.6 * 1024 * 1024) / 8), up: Math.floor((0.256 * 1024 * 1024) / 8) },
  'intermittent-300ms': { latency: 300, down: Math.floor((10 * 1024 * 1024) / 8), up: Math.floor((1 * 1024 * 1024) / 8) },
};

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function appendEvidence(record: Record<string, unknown>): void {
  if (!EVIDENCE_FILE) return;
  mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  appendFileSync(EVIDENCE_FILE, `${JSON.stringify(record)}\n`);
}

function commonRecord(action: string) {
  return {
    v: 1,
    cell: CELL,
    mode: MODE,
    block: BLOCK,
    surface: 'portal',
    flow: 'portal-vendor-quote',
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

function isVendorBusiness(method: string, pathname: string): boolean {
  if (method === 'GET') {
    return pathname === '/vendor/rfqs' || /^\/vendor\/rfqs\/[0-9a-f-]{36}(?:\/quote)?$/i.test(pathname);
  }
  if (method === 'POST') {
    return /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote(?:\/file)?$/i.test(pathname);
  }
  return false;
}

function createTracker(page: Page) {
  const pending = new Map<Request, { kind: 'activity' | 'business'; start: number; bytes: number; path: string; method: string }>();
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
  let businessList: { path: string; method: string; elapsed: number; status: number; requestId?: string }[] = [];
  const origin = new URL(required('PORTAL_E2E_BASE_URL')).origin;
  const onRequest = (request: Request) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (url.origin !== origin) return;
    const method = request.method().toUpperCase();
    if (method === 'POST' && url.pathname === '/telemetry/activity') {
      let bytes = 0;
      try {
        bytes = request.postDataBuffer()?.byteLength ?? 0;
      } catch {
        bytes = 0;
      }
      pending.set(request, { kind: 'activity', start: performance.now(), bytes, path: url.pathname, method });
      return;
    }
    if (isVendorBusiness(method, url.pathname)) {
      const actionHeader = request.headers()['next-action'];
      if (method === 'GET' || actionHeader !== undefined || url.pathname.endsWith('/file')) {
        pending.set(request, { kind: 'business', start: performance.now(), bytes: 0, path: url.pathname, method });
      }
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
      businessList.push({
        path: info.path,
        method: info.method,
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
      businessList = [];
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
    business() {
      return [...businessList];
    },
    dispose() {
      page.off('request', onRequest);
      page.off('response', onResponse);
    },
  };
}

async function applyVariant(page: Page, browserName: string): Promise<void> {
  if (browserName !== VARIANT.engine) throw new Error(`Variant engine ${VARIANT.engine} does not match ${browserName}`);
  if (VARIANT.device === 'cpu-4x' || (VARIANT.network !== 'lan' && VARIANT.network !== 'offline')) {
    if (browserName !== 'chromium') throw new Error('CPU and network throttling variants require Chromium');
    const cdp = await page.context().newCDPSession(page);
    if (VARIANT.device === 'cpu-4x') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    if (VARIANT.network !== 'lan' && VARIANT.network !== 'offline') {
      const profile = NETWORK_PROFILES[VARIANT.network];
      if (!profile) throw new Error(`Unknown network variant ${VARIANT.network}`);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: profile.latency,
        downloadThroughput: profile.down,
        uploadThroughput: profile.up,
      });
    }
  }
}

async function recordBrowser(page: Page, firstLoadMs: number): Promise<void> {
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
    ...commonRecord(`browser-${randomUUID()}`),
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

async function finishActivity(page: Page, tracker: ReturnType<typeof createTracker>): Promise<void> {
  if (!EVIDENCE_FILE) return;
  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await page.waitForTimeout(500);
  } catch {
    // A page that is already gone has no pending flush to observe.
  }
  const snap = tracker.lifetime();
  appendEvidence({
    ...commonRecord(`activity-${randomUUID()}`),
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

async function runAction(
  page: Page,
  tracker: ReturnType<typeof createTracker>,
  match: { path: RegExp; method?: string },
  fn: () => Promise<void>,
  options: { slowUpload?: boolean } = {},
): Promise<void> {
  tracker.reset();
  const started = performance.now();
  let ok = false;
  let failure: unknown;
  try {
    await fn();
    ok = true;
  } catch (error) {
    failure = error;
  } finally {
    const pageMs = performance.now() - started;
    const snap = tracker.snapshot();
    const business = tracker.business();
    const matched = business.find(
      (entry) => entry.status < 400 && match.path.test(entry.path) && (match.method === undefined || entry.method === match.method),
    );
    appendEvidence({
      ...commonRecord(randomUUID()),
      kind: 'action',
      matched: Boolean(matched),
      success: ok,
      pageMs: round(pageMs),
      ...(matched ? { ackMs: round(matched.elapsed) } : {}),
      ...(matched?.requestId ? { requestIds: [matched.requestId] } : {}),
      ...(options.slowUpload ? { slowUpload: true } : {}),
      activityRequests: snap.activityRequests,
      activityBytes: snap.activityBytes,
      activityAccepted: snap.activityAccepted,
      activityStatuses: snap.activityStatuses,
      lossCount: snap.lossCount,
    });
  }
  if (failure) throw failure;
}

async function openWithLoad(page: Page, pathname: string): Promise<number> {
  const started = performance.now();
  const response = await page.goto(pathname);
  await page.waitForLoadState('load');
  if (!response || response.status() >= 400) throw new Error(`GET ${pathname} answered ${response?.status()}`);
  return performance.now() - started;
}

test.describe('activity pilot: portal vendor quotation', () => {
  test('filter and open an RFQ, upload a PDF and submit a quotation once', async ({ page, browserName }) => {
    test.setTimeout(240_000);
    await applyVariant(page, browserName);
    const tracker = createTracker(page);
    try {
      const firstLoadMs = await openWithLoad(page, '/vendor/rfqs');
      await recordBrowser(page, firstLoadMs);
      const rowLink = page.getByRole('table', { name: 'Your requests for quotation' }).locator(`a[href="/vendor/rfqs/${RFQ_ID}"]`);
      await expect(rowLink).toBeVisible();
      const number = (await rowLink.innerText()).trim();
      expect(number.length).toBeGreaterThan(0);

      await runAction(page, tracker, { path: /^\/vendor\/rfqs$/, method: 'GET' }, async () => {
        const search = page.getByRole('searchbox', { name: 'Search requests' });
        await search.fill(number);
        await expect
          .poll(() => new URL(page.url()).searchParams.get('q'), { timeout: 30_000 })
          .toBe(number);
        await expect(rowLink).toBeVisible();
      });

      await runAction(page, tracker, { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}$/i, method: 'GET' }, async () => {
        await rowLink.click();
        await page.waitForURL(new RegExp(`/vendor/rfqs/${RFQ_ID}$`), { timeout: 60_000 });
        await expect(page.getByRole('heading', { level: 1, name: number })).toBeVisible();
      });

      await runAction(page, tracker, { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote$/i, method: 'GET' }, async () => {
        await page.getByRole('link', { name: 'Submit quotation' }).click();
        await page.waitForURL(new RegExp(`/vendor/rfqs/${RFQ_ID}/quote$`), { timeout: 60_000 });
        await expect(page.getByRole('heading', { level: 1, name: 'Submit a quotation' })).toBeVisible();
        await page.waitForLoadState('networkidle');
      });

      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
      await runAction(page, tracker, { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote\/file$/i, method: 'POST' }, async () => {
        await page.getByLabel('Your quotation', { exact: true }).setInputFiles(PDF);
        await expect(page.getByRole('list', { name: 'Uploaded file' })).toContainText('quotation.pdf', {
          timeout: 60_000,
        });
      });
      await page.getByLabel('Total of your quotation').pressSequentially('2018180.00');
      await page.getByLabel(/^Your reference/).fill(`ACT-${stamp}`);
      await fillDateField(page, 'Prices valid until', '2999-12-31');
      await page.getByLabel(/^Delivery time in days/).fill('14');
      await runAction(page, tracker, { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote$/i, method: 'POST' }, async () => {
        await page.getByRole('button', { name: 'Submit quotation' }).click();
        await page.waitForURL(new RegExp(`/vendor/rfqs/${RFQ_ID}/quote\\?sent=1$`), { timeout: 60_000 });
        await expect(
          page.getByRole('status').filter({ hasText: 'We received your quotation' }),
        ).toBeVisible();
      });
    } finally {
      await finishActivity(page, tracker);
      tracker.dispose();
    }
  });

  test('a slow upload blocks submit, Escape closes the currency menu and submit remains one action', async ({ page, browserName }) => {
    test.setTimeout(240_000);
    await applyVariant(page, browserName);
    const tracker = createTracker(page);
    const uploadPattern = `**/vendor/rfqs/${RFQ_ID}/quote/file`;
    try {
      await openWithLoad(page, `/vendor/rfqs/${RFQ_ID}/quote`);
      await page.waitForLoadState('networkidle');
      const currencyTrigger = page.locator('input[name="currency"]').locator('..').getByRole('button');
      await currencyTrigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('listbox')).toBeHidden();

      let releaseUpload: (() => void) | undefined;
      const uploadGate = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      await page.route(uploadPattern, async (route) => {
        await uploadGate;
        await route.continue();
      });
      const submit = page.getByRole('button', { name: 'Submit quotation' });
      await runAction(
        page,
        tracker,
        { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote\/file$/i, method: 'POST' },
        async () => {
          await page.getByLabel('Your quotation', { exact: true }).setInputFiles(PDF);
          await expect(submit).toBeDisabled();
          await expect(page.getByRole('status').filter({ hasText: 'Uploading the file' })).toBeVisible();
          releaseUpload?.();
          await expect(page.getByRole('list', { name: 'Uploaded file' })).toContainText('quotation.pdf', {
            timeout: 60_000,
          });
          await expect(submit).toBeEnabled();
        },
        { slowUpload: true },
      );
      await page.unroute(uploadPattern);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
      await page.getByLabel('Total of your quotation').pressSequentially('2018180.00');
      await page.getByLabel(/^Your reference/).fill(`ACT-SLOW-${stamp}`);
      await fillDateField(page, 'Prices valid until', '2999-12-31');
      await page.getByLabel(/^Delivery time in days/).fill('7');
      await runAction(page, tracker, { path: /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote$/i, method: 'POST' }, async () => {
        await submit.click();
        await page.waitForURL(new RegExp(`/vendor/rfqs/${RFQ_ID}/quote\\?sent=1$`), { timeout: 60_000 });
        await expect(
          page.getByRole('status').filter({ hasText: 'We received your quotation' }),
        ).toBeVisible();
      });
    } finally {
      await finishActivity(page, tracker);
      await page.unroute(uploadPattern).catch(() => undefined);
      tracker.dispose();
    }
  });

  test('a foreign, queued-closed or unknown RFQ id is indistinguishable from missing on both pages', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    await applyVariant(page, browserName);
    const foreignId = required('PORTAL_E2E_VENDOR_FOREIGN_ID');
    const closedId = '00000000-0000-4000-8000-000000000000';
    const started = performance.now();
    await page.goto('/vendor/rfqs');
    await page.waitForLoadState('load');
    await recordBrowser(page, performance.now() - started);
    for (const id of [foreignId, closedId, 'not-a-uuid']) {
      for (const pathName of [`/vendor/rfqs/${id}`, `/vendor/rfqs/${id}/quote`]) {
        const start = performance.now();
        await page.goto(pathName);
        await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByLabel('Your quotation', { exact: true })).toHaveCount(0);
        appendEvidence({
          ...commonRecord(randomUUID()),
          kind: 'negative',
          matched: false,
          success: true,
          pageMs: round(performance.now() - start),
        });
      }
    }
    const start = performance.now();
    const res = await page.request.post('/telemetry/activity', {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      data: '{}',
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    expect(res.status()).toBe(403);
    expect(['origin_forbidden', 'diagnostics_off']).toContain(body.error);
    appendEvidence({
      ...commonRecord(randomUUID()),
      kind: 'negative',
      matched: false,
      success: true,
      pageMs: round(performance.now() - start),
    });
  });
});
