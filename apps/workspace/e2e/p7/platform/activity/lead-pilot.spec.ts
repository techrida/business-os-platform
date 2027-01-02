import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type BrowserContext, type Locator, type Page, type Request, type Response } from '@playwright/test';

import { ensureLeadOwner } from '../../../helpers/lead-owner';
import { signInAs } from '../../../helpers/memo-flow';
import { chooseOption, selectByName } from '../../../helpers/select';

const CUSTOMER = 'Dev Customer Co';
const CELL = process.env.ACTIVITY_COMPARE_CELL ?? 'workspace-lead';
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

const NETWORK_PROFILES: Record<string, { latency: number; down: number; up: number }> = {
  '10-1-40ms': { latency: 40, down: Math.floor((10 * 1024 * 1024) / 8), up: Math.floor((1 * 1024 * 1024) / 8) },
  '1.6-0.256-150ms': { latency: 150, down: Math.floor((1.6 * 1024 * 1024) / 8), up: Math.floor((0.256 * 1024 * 1024) / 8) },
  'intermittent-300ms': { latency: 300, down: Math.floor((10 * 1024 * 1024) / 8), up: Math.floor((1 * 1024 * 1024) / 8) },
};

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

if (VARIANT.input === 'touch' && VARIANT.device !== 'midrange-phone') {
  throw new Error('ACTIVITY_INPUT=touch requires ACTIVITY_DEVICE=midrange-phone');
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

interface Tracker {
  reset(): void;
  snapshot(): { activityRequests: number; activityBytes: number; activityAccepted: number; activityStatuses: number[]; lossCount: number };
  lifetime(): { activityRequests: number; activityBytes: number; activityAccepted: number; activityStatuses: number[]; lossCount: number };
  business(): { method: string; path: string; elapsed: number; status: number; requestId?: string }[];
  dispose(): void;
}

function isLeadBusiness(method: string, pathname: string): boolean {
  if (method === 'GET' && /^\/leads\/[0-9a-f-]{36}$/i.test(pathname)) return true;
  if (method === 'POST' && (/^\/leads\/new$/.test(pathname) || /^\/leads\/[0-9a-f-]{36}$/i.test(pathname))) return true;
  return false;
}

function createTracker(page: Page): Tracker {
  const pending = new Map<Request, { kind: 'activity' | 'business'; start: number; bytes: number; method: string; path: string }>();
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
  let businessList: { method: string; path: string; elapsed: number; status: number; requestId?: string }[] = [];
  const origin = new URL(appBase()).origin;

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
      pending.set(request, { kind: 'activity', start: performance.now(), bytes, method, path: url.pathname });
      return;
    }
    if (isLeadBusiness(method, url.pathname) && (method === 'GET' || request.headers()['next-action'] !== undefined)) {
      pending.set(request, { kind: 'business', start: performance.now(), bytes: 0, method, path: url.pathname });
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
        method: info.method,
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

async function installProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const probe = { longTasks: [] as number[], frameStalls: [] as number[], maxFrameGapMs: 0 };
    (window as unknown as { __activityProbe?: typeof probe }).__activityProbe = probe;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) probe.longTasks.push(Math.round(entry.duration));
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch {
      // longtask observation is engine-dependent; the gap probe still records frame stalls.
    }
    let last = performance.now();
    const tick = (now: number) => {
      const gap = now - last;
      if (gap > probe.maxFrameGapMs) probe.maxFrameGapMs = Math.round(gap);
      if (gap > 50) probe.frameStalls.push(Math.round(gap));
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function applyVariant(page: Page, browserName: string): Promise<void> {
  if (browserName !== VARIANT.engine) {
    throw new Error(`Variant engine ${VARIANT.engine} does not match browser ${browserName}`);
  }
  if (VARIANT.device === 'midrange-phone') {
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const needsCdp = VARIANT.device === 'cpu-4x' || (VARIANT.network !== 'lan' && VARIANT.network !== 'offline');
  if (!needsCdp) return;
  if (browserName !== 'chromium') throw new Error('CPU and network throttling variants require Chromium');
  const context = page.context();
  const cdp = await context.newCDPSession(page);
  if (VARIANT.device === 'cpu-4x') {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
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

async function openSignedIn(browser: import('@playwright/test').Browser, key: string, browserName: string): Promise<{ context: BrowserContext; page: Page }> {
  const base = appBase();
  const signed = await signInAs(browser, base, key);
  let context = signed.context;
  let page = signed.page;
  if (VARIANT.device === 'midrange-phone') {
    const state = await context.storageState();
    await context.close();
    context = await browser.newContext({
      baseURL: base,
      storageState: state,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    page = await context.newPage();
  }
  await applyVariant(page, browserName);
  await installProbe(page);
  return { context, page };
}

async function activate(locator: Locator): Promise<void> {
  if (VARIANT.input === 'keyboard') {
    await locator.focus();
    await locator.press('Enter');
  } else if (VARIANT.input === 'touch') {
    await locator.tap();
  } else {
    await locator.click();
  }
}

async function openPage(page: Page, pathname: string): Promise<number> {
  if (VARIANT.navigation === 'warm') {
    await page.goto('/');
    await page.waitForLoadState('load');
  }
  const started = performance.now();
  const response = await page.goto(pathname);
  await page.waitForLoadState('load');
  if (!response || response.status() >= 400) throw new Error(`GET ${pathname} answered ${response?.status()}`);
  return performance.now() - started;
}

async function recordBrowser(page: Page, flow: string, firstLoadMs: number): Promise<void> {
  const metrics = await page.evaluate(() => {
    const win = window as unknown as {
      __activityProbe?: { longTasks: number[]; frameStalls: number[]; maxFrameGapMs: number };
      performance: Performance & { memory?: { usedJSHeapSize?: number } };
    };
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const initialTransferBytes =
      (nav?.transferSize ?? 0) +
      resources
        .filter((resource) => ['script', 'link', 'css', 'img', 'font'].includes(resource.initiatorType))
        .reduce((total, resource) => total + (resource.transferSize || 0), 0);
    return {
      initialTransferBytes: Math.round(initialTransferBytes),
      heapBytes: typeof win.performance.memory?.usedJSHeapSize === 'number' ? win.performance.memory.usedJSHeapSize : null,
      longTasks: win.__activityProbe?.longTasks ?? [],
      frameStalls: win.__activityProbe?.frameStalls ?? [],
      maxFrameGapMs: win.__activityProbe?.maxFrameGapMs ?? 0,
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
    longTasks: metrics.longTasks,
    frameStalls: metrics.frameStalls,
    maxFrameGapMs: metrics.maxFrameGapMs,
  });
}

async function runAction(
  page: Page,
  tracker: Tracker,
  flow: string,
  matchPath: RegExp,
  fn: () => Promise<void>,
  options: { budgetClass?: string } = {},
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
      ...commonRecord(flow, randomUUID()),
      kind: 'action',
      matched: Boolean(matched),
      success: ok,
      pageMs: round(pageMs),
      budgetClass: options.budgetClass ?? 'action',
      ...(matched ? { ackMs: round(matched.elapsed), ...(matched.requestId ? { requestIds: [matched.requestId] } : {}) } : { requestIds: [] as string[] }),
      activityRequests: snap.activityRequests,
      activityBytes: snap.activityBytes,
      activityAccepted: snap.activityAccepted,
      activityStatuses: snap.activityStatuses,
      lossCount: snap.lossCount,
    });
  }
  if (failure) throw failure;
}

async function finishActivity(page: Page, tracker: Tracker, flow: string): Promise<void> {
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

async function runOfflineProbe(page: Page, flow: string): Promise<void> {
  const context = page.context();
  await context.setOffline(true);
  const started = performance.now();
  let failed = false;
  try {
    await page.goto('/leads/new', { timeout: 5000 });
  } catch {
    failed = true;
  }
  const pageMs = performance.now() - started;
  await context.setOffline(false);
  if (!failed) throw new Error('Offline navigation unexpectedly succeeded; the offline variant requires an explicit failure');
  appendEvidence({
    ...commonRecord(flow, randomUUID()),
    kind: 'action',
    matched: false,
    success: false,
    expectedFailure: true,
    pageMs: round(pageMs),
  });
}

async function openNewLead(page: Page): Promise<number> {
  return openPage(page, '/leads/new');
}

async function pickCustomer(page: Page): Promise<string> {
  const company = page.getByRole('combobox', { name: 'Company or organization', exact: true });
  await company.fill(CUSTOMER);
  const option = page.getByRole('option').filter({ hasText: CUSTOMER }).first();
  await expect(option).toBeVisible({ timeout: 30_000 });
  await option.click();
  const hidden = page.locator('input[name="customerId"]');
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toHaveValue(/^[0-9a-f-]{36}$/i);
  return hidden.inputValue();
}

async function fillLead(
  page: Page,
  input: { title: string; company?: string; customer?: boolean; contact: string; email: string },
): Promise<string | null> {
  await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(input.title);
  await chooseOption(selectByName(page, 'source'), 'referral');
  let customerId: string | null = null;
  if (input.customer) {
    customerId = await pickCustomer(page);
  } else {
    const company = page.getByRole('combobox', { name: 'Company or organization', exact: true });
    await company.fill(input.company!);
    await company.press('Escape');
  }
  const contact = page.getByRole('combobox', { name: 'Contact person', exact: true });
  await contact.fill(input.contact);
  await contact.press('Tab');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(input.email);
  await ensureLeadOwner(page);
  return customerId;
}

async function submitLead(page: Page, title: string): Promise<void> {
  const button = page.getByRole('button', { name: 'Create lead', exact: true });
  await activate(button);
  await page.waitForURL(/\/leads\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

async function leadIdFromUrl(page: Page): Promise<string> {
  const id = /\/([0-9a-f-]{36})$/.exec(new URL(page.url()).pathname)?.[1];
  if (!id) throw new Error(`No lead id in ${page.url()}`);
  return id;
}

test.describe('activity pilot: workspace lead', () => {
  test('create Lead A linked to a customer, then Lead B under the same company with advisory, continue new, distinct ids and customer history', async ({ browser, browserName }) => {
    test.setTimeout(240_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    try {
      if (VARIANT.network === 'offline') {
        await openPage(page, '/leads/new');
        await runOfflineProbe(page, 'create-lead');
        return;
      }
      const firstLoadMs = await openNewLead(page);
      await recordBrowser(page, 'create-lead', firstLoadMs);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const titleA = `Activity lead A ${stamp}`;
      await fillLead(page, { title: titleA, customer: true, contact: `Contact A ${stamp}`, email: `contact-a-${stamp}@example.test` });
      let customerId = '';
      await runAction(page, tracker, 'create-lead', /^\/leads\/new$/, async () => {
        customerId = (await page.locator('input[name="customerId"]').inputValue()) || customerId;
        await submitLead(page, titleA);
      });
      const leadA = await leadIdFromUrl(page);
      expect(customerId).toMatch(/^[0-9a-f-]{36}$/i);

      const secondLoadMs = await openNewLead(page);
      await recordBrowser(page, 'create-lead', secondLoadMs);
      const titleB = `Activity lead B ${stamp}`;
      await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(titleB);
      await chooseOption(selectByName(page, 'source'), 'referral');
      const company = page.getByRole('combobox', { name: 'Company or organization', exact: true });
      await company.fill(CUSTOMER);
      await expect(page.getByRole('option').filter({ hasText: titleA })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('option').filter({ hasText: CUSTOMER }).first()).toBeVisible();
      await page.getByRole('option').filter({ hasText: CUSTOMER }).first().click();
      await expect(page.locator('input[name="customerId"]')).toHaveValue(/^[0-9a-f-]{36}$/i);
      await company.click();
      const continueNew = page.getByRole('option', { name: 'Continue with a new Lead' });
      await expect(continueNew).toBeVisible();
      await continueNew.click();
      const contact = page.getByRole('combobox', { name: 'Contact person', exact: true });
      await contact.fill(`Contact B ${stamp}`);
      await contact.press('Tab');
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`contact-b-${stamp}@example.test`);
      await ensureLeadOwner(page);
      await runAction(page, tracker, 'create-lead', /^\/leads\/new$/, async () => {
        await submitLead(page, titleB);
      });
      const leadB = await leadIdFromUrl(page);
      expect(leadB).not.toBe(leadA);

      await openPage(page, `/leads/${leadA}`);
      await expect(page.getByRole('heading', { level: 1, name: titleA })).toBeVisible();
      await openPage(page, `/customers/${customerId}`);
      const related = page.getByRole('table', { name: 'Related leads' });
      await expect(related.getByRole('link', { name: titleA })).toBeVisible();
      await expect(related.getByRole('link', { name: titleB })).toBeVisible();
    } finally {
      await finishActivity(page, tracker, 'create-lead');
      tracker.dispose();
      await context.close();
    }
  });

  test('open-existing navigation from the advisory opens the lead with zero creates', async ({ browser, browserName }) => {
    test.setTimeout(240_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    try {
      if (VARIANT.network === 'offline') {
        await openPage(page, '/leads/new');
        await runOfflineProbe(page, 'open-existing-lead');
        return;
      }
      const firstLoadMs = await openNewLead(page);
      await recordBrowser(page, 'open-existing-lead', firstLoadMs);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const company = `Activity existing ${stamp}`;
      const title = `Activity existing lead ${stamp}`;
      await fillLead(page, { title, company, contact: `Existing Contact ${stamp}`, email: `existing-${stamp}@example.test` });
      await runAction(page, tracker, 'create-lead', /^\/leads\/new$/, async () => {
        await submitLead(page, title);
      });
      const leadId = await leadIdFromUrl(page);

      await openNewLead(page);
      const companyBox = page.getByRole('combobox', { name: 'Company or organization', exact: true });
      await companyBox.fill(company);
      const existingOption = page.getByRole('option').filter({ hasText: title }).first();
      await expect(existingOption).toBeVisible({ timeout: 30_000 });
      tracker.reset();
      await runAction(
        page,
        tracker,
        'open-existing-lead',
        /^\/leads\/[0-9a-f-]{36}$/i,
        async () => {
          await existingOption.click();
          await page.waitForURL(new RegExp(`/leads/${leadId}$`), { timeout: 60_000 });
          await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
        },
      );
      const business = tracker.business();
      expect(business.filter((entry) => entry.method === 'POST' && entry.path === '/leads/new')).toHaveLength(0);
      expect(business.some((entry) => entry.method === 'GET' && entry.path === `/leads/${leadId}`)).toBe(true);
    } finally {
      await finishActivity(page, tracker, 'open-existing-lead');
      tracker.dispose();
      await context.close();
    }
  });

  test('typed-unlinked branch keeps free text and creates an unlinked lead', async ({ browser, browserName }) => {
    test.setTimeout(240_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    try {
      if (VARIANT.network === 'offline') {
        await openPage(page, '/leads/new');
        await runOfflineProbe(page, 'typed-unlinked');
        return;
      }
      const firstLoadMs = await openNewLead(page);
      await recordBrowser(page, 'typed-unlinked', firstLoadMs);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const title = `Activity unlinked lead ${stamp}`;
      const companyName = `Unlinked Company ${stamp}`;
      await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(title);
      await chooseOption(selectByName(page, 'source'), 'referral');
      const company = page.getByRole('combobox', { name: 'Company or organization', exact: true });
      await company.fill(companyName);
      const continueNew = page.getByRole('option', { name: 'Continue with a new Lead' });
      await expect(continueNew).toBeVisible({ timeout: 30_000 });
      await continueNew.click();
      await expect(page.locator('input[name="customerId"]')).toHaveCount(0);
      const contact = page.getByRole('combobox', { name: 'Contact person', exact: true });
      await contact.fill(`Unlinked Contact ${stamp}`);
      await contact.press('Tab');
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`unlinked-${stamp}@example.test`);
      await ensureLeadOwner(page);
      await runAction(page, tracker, 'typed-unlinked', /^\/leads\/new$/, async () => {
        await submitLead(page, title);
      });
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      expect(page.url()).not.toContain('customerId');
    } finally {
      await finishActivity(page, tracker, 'typed-unlinked');
      tracker.dispose();
      await context.close();
    }
  });

  test('double click creates exactly one lead', async ({ browser, browserName }) => {
    test.setTimeout(240_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    try {
      if (VARIANT.network === 'offline') {
        await openPage(page, '/leads/new');
        await runOfflineProbe(page, 'double-click');
        return;
      }
      const firstLoadMs = await openNewLead(page);
      await recordBrowser(page, 'double-click', firstLoadMs);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const title = `Activity double lead ${stamp}`;
      await fillLead(page, {
        title,
        company: `Double Company ${stamp}`,
        contact: `Double Contact ${stamp}`,
        email: `double-${stamp}@example.test`,
      });
      await runAction(page, tracker, 'double-click', /^\/leads\/new$/, async () => {
        const button = page.getByRole('button', { name: 'Create lead', exact: true });
        if (VARIANT.input === 'keyboard') {
          await button.focus();
          await button.press('Enter').catch(() => undefined);
          await button.press('Enter').catch(() => undefined);
        } else if (VARIANT.input === 'touch') {
          await button.tap().catch(() => undefined);
          await button.tap({ timeout: 1500 }).catch(() => undefined);
        } else {
          await button.click().catch(() => undefined);
          await button.click({ timeout: 1500 }).catch(() => undefined);
        }
        await page.waitForURL(/\/leads\/[0-9a-f-]{36}$/, { timeout: 60_000 });
        await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      });
      await openPage(page, `/leads?q=${encodeURIComponent(title)}`);
      await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(1);
    } finally {
      await finishActivity(page, tracker, 'double-click');
      tracker.dispose();
      await context.close();
    }
  });

  test('same title shows the advisory and a cross-tenant lead preserves protected not-found', async ({ browser, browserName }) => {
    test.setTimeout(240_000);
    const { context, page } = await openSignedIn(browser, 'sales', browserName);
    const tracker = createTracker(page);
    let denied: { context: BrowserContext; page: Page } | undefined;
    try {
      if (VARIANT.network === 'offline') {
        await openPage(page, '/leads/new');
        await runOfflineProbe(page, 'same-title');
        return;
      }
      const firstLoadMs = await openNewLead(page);
      await recordBrowser(page, 'same-title', firstLoadMs);
      const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const company = `Same Title Company ${stamp}`;
      const title = `Activity same title ${stamp}`;
      await fillLead(page, {
        title,
        company,
        contact: `Same Contact ${stamp}`,
        email: `same-${stamp}@example.test`,
      });
      await runAction(page, tracker, 'same-title', /^\/leads\/new$/, async () => {
        await submitLead(page, title);
      });
      const leadId = await leadIdFromUrl(page);

      await openNewLead(page);
      await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(title);
      const companyBox = page.getByRole('combobox', { name: 'Company or organization', exact: true });
      await companyBox.fill(company);
      const existingOption = page.getByRole('option').filter({ hasText: title }).first();
      await expect(existingOption).toBeVisible({ timeout: 30_000 });
      await runAction(
        page,
        tracker,
        'open-existing-lead',
        /^\/leads\/[0-9a-f-]{36}$/i,
        async () => {
          await existingOption.click();
          const confirm = page.getByRole('dialog', { name: 'Leave this form?' });
          await expect(confirm).toBeVisible();
          await confirm.getByRole('button', { name: 'Discard and open lead', exact: true }).click();
          await page.waitForURL(new RegExp(`/leads/${leadId}$`), { timeout: 60_000 });
          await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
        },
      );

      denied = await openSignedIn(browser, 'founder2', browserName);
      const started = performance.now();
      await denied.page.goto(`/leads/${leadId}`);
      await expect(denied.page.getByRole('heading', { name: 'Page not found' })).toBeVisible({ timeout: 30_000 });
      expect(await denied.page.getByText(title).count()).toBe(0);
      appendEvidence({
        ...commonRecord('permission-denied', randomUUID()),
        kind: 'negative',
        matched: false,
        success: true,
        pageMs: round(performance.now() - started),
      });
    } finally {
      await finishActivity(page, tracker, 'same-title');
      tracker.dispose();
      await context.close();
      await denied?.context.close();
    }
  });
});
