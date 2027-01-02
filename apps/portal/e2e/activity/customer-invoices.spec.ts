import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page, type Request, type Response } from '@playwright/test';

const CELL = process.env.ACTIVITY_COMPARE_CELL ?? 'portal-invoices';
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
const STORAGE_STATE = process.env.PORTAL_E2E_STORAGE_STATE;

test.use({
  ...(BASE_URL ? { baseURL: BASE_URL } : {}),
  ...(STORAGE_STATE ? { storageState: STORAGE_STATE } : {}),
  acceptDownloads: true,
  ...(VARIANT.device === 'midrange-phone'
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : {}),
});

test.beforeEach(() => {
  const base = required('PORTAL_E2E_BASE_URL');
  required('PORTAL_E2E_STORAGE_STATE');
  assertIsolation(base);
});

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
    flow: 'portal-invoices',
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

function isInvoiceBusiness(method: string, pathname: string): boolean {
  if (method !== 'GET') return false;
  return (
    pathname === '/invoices' ||
    /^\/invoices\/[0-9a-f-]{36}$/i.test(pathname) ||
    /^\/invoices\/[0-9a-f-]{36}\/document(?:\/preview)?$/i.test(pathname)
  );
}

function createTracker(page: Page) {
  const pending = new Map<Request, { kind: 'activity' | 'business'; start: number; bytes: number; path: string }>();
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
  let businessList: { path: string; elapsed: number; status: number; requestId?: string }[] = [];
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
      pending.set(request, { kind: 'activity', start: performance.now(), bytes, path: url.pathname });
    } else if (isInvoiceBusiness(method, url.pathname)) {
      pending.set(request, { kind: 'business', start: performance.now(), bytes: 0, path: url.pathname });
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
  matchPath: RegExp,
  fn: () => Promise<void>,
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
    const matched = business.find((entry) => entry.status < 400 && matchPath.test(entry.path));
    appendEvidence({
      ...commonRecord(randomUUID()),
      kind: 'action',
      matched: Boolean(matched),
      success: ok,
      pageMs: round(pageMs),
      ...(matched ? { ackMs: round(matched.elapsed) } : {}),
      ...(matched?.requestId ? { requestIds: [matched.requestId] } : {}),
      activityRequests: snap.activityRequests,
      activityBytes: snap.activityBytes,
      activityAccepted: snap.activityAccepted,
      activityStatuses: snap.activityStatuses,
      lossCount: snap.lossCount,
    });
  }
  if (failure) throw failure;
}

async function openInvoices(page: Page): Promise<number> {
  const started = performance.now();
  const response = await page.goto('/invoices');
  await page.waitForLoadState('load');
  if (!response || response.status() >= 400) throw new Error(`Portal invoices answered ${response?.status()}`);
  return performance.now() - started;
}

async function firstInvoiceLink(page: Page) {
  const table = page.getByRole('table', { name: 'Your invoices' });
  await expect(table).toBeVisible();
  const link = table.locator('a[href^="/invoices/"]').filter({ hasText: /INV/ }).first();
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  const number = (await link.innerText()).trim();
  if (!href || !number) throw new Error('The invoice list has no invoice row');
  return { href, number };
}

test.describe('activity pilot: portal customer invoices', () => {
  test('filter, open, download and preview an invoice with real download bytes', async ({ page, browserName }) => {
    test.setTimeout(180_000);
    await applyVariant(page, browserName);
    const tracker = createTracker(page);
    try {
      const firstLoadMs = await openInvoices(page);
      await recordBrowser(page, firstLoadMs);
      const { href, number } = await firstInvoiceLink(page);

      await runAction(page, tracker, /^\/invoices$/, async () => {
        const search = page.getByRole('searchbox', { name: 'Search invoices' });
        await search.fill(number);
        await expect
          .poll(() => new URL(page.url()).searchParams.get('q'), { timeout: 30_000 })
          .toBe(number);
        await expect(page.getByRole('row').filter({ hasText: number }).first()).toBeVisible();
      });

      let invoiceId = '';
      await runAction(page, tracker, /^\/invoices\/[0-9a-f-]{36}$/i, async () => {
        const link = page
          .getByRole('table', { name: 'Your invoices' })
          .locator('a[href^="/invoices/"]')
          .filter({ hasText: number })
          .first();
        await link.click();
        await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/i, { timeout: 60_000 });
        await expect(page.getByRole('heading', { level: 1 })).toContainText('INV');
        invoiceId = /\/([0-9a-f-]{36})$/.exec(new URL(page.url()).pathname)?.[1] ?? '';
      });
      expect(invoiceId).toMatch(/^[0-9a-f-]{36}$/i);

      await runAction(page, tracker, /^\/invoices\/[0-9a-f-]{36}\/document$/i, async () => {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 60_000 }),
          page.getByRole('button', { name: 'Download', exact: true }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
        const saved = await download.path();
        if (!saved) throw new Error('The download produced no file path');
        const bytes = readFileSync(saved);
        expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
      });

      await runAction(page, tracker, /^\/invoices\/[0-9a-f-]{36}\/document\/preview$/i, async () => {
        await page.getByRole('button', { name: 'View PDF', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.getByRole('heading', { name: /\.pdf$/i })).toBeVisible();
        await expect(dialog.getByText('No preview')).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Close preview', exact: true }).click();
        await expect(dialog).toBeHidden();
      });
    } finally {
      await finishActivity(page, tracker);
      tracker.dispose();
    }
  });

  test('draft and foreign invoice ids keep the same not-found response and telemetry rejects a foreign origin', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    await applyVariant(page, browserName);
    const draftId = required('PORTAL_E2E_DRAFT_ID');
    const foreignId = required('PORTAL_E2E_FOREIGN_INVOICE_ID');
    const started = performance.now();
    await page.goto('/invoices');
    await page.waitForLoadState('load');
    await recordBrowser(page, performance.now() - started);
    for (const id of [draftId, foreignId]) {
      const start = performance.now();
      await page.goto(`/invoices/${id}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Invoice not found' })).toBeVisible();
      const pdf = await page.request.get(`/invoices/${id}/document`);
      expect(pdf.status()).toBe(404);
      expect(await pdf.text()).toBe('Invoice not found.');
      appendEvidence({
        ...commonRecord(randomUUID()),
        kind: 'negative',
        matched: false,
        success: true,
        pageMs: round(performance.now() - start),
      });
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

  test('keyboard search clear and Enter navigation keep the list usable at a narrow viewport', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    await applyVariant(page, browserName);
    const tracker = createTracker(page);
    try {
      const firstLoadMs = await openInvoices(page);
      await recordBrowser(page, firstLoadMs);
      const { number } = await firstInvoiceLink(page);
      await runAction(page, tracker, /^\/invoices$/, async () => {
        const search = page.getByRole('searchbox', { name: 'Search invoices' });
        await search.fill(number);
        await expect
          .poll(() => new URL(page.url()).searchParams.get('q'), { timeout: 30_000 })
          .toBe(number);
        await search.focus();
        await page.keyboard.press('Escape');
        await expect(search).toHaveValue('');
        await expect.poll(() => new URL(page.url()).searchParams.get('q'), { timeout: 30_000 }).toBeNull();
      });
      await runAction(page, tracker, /^\/invoices\/[0-9a-f-]{36}$/i, async () => {
        const link = page.getByRole('table', { name: 'Your invoices' }).locator('a[href^="/invoices/"]').first();
        await link.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/i, { timeout: 60_000 });
        await expect(page.getByRole('heading', { level: 1 })).toContainText('INV');
      });
      await page.setViewportSize({ width: 390, height: 844 });
      const overflows = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      );
      expect(overflows).toBe(false);
    } finally {
      await finishActivity(page, tracker);
      tracker.dispose();
    }
  });
});
