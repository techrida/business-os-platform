import { expect, test, type Page } from '@playwright/test';

import {
  createDraftMemo,
  inboxRow,
  openFromInbox,
  readPreviewSteps,
  signInAs,
  submitMemo,
  type Signed,
} from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

// The smoke list of NFR-5.15: 10 short flows that must work in every supported browser engine.
// QA runs it in Firefox and WebKit on release pull requests (firefox-smoke, webkit-smoke, report only),
// and in Chromium on every run (p7), so the spec itself stays green.
// It changes no data except one memo it submits and rejects.
// Never skip an engine: a failure in one engine is the finding.

/** The landing heading of a staff persona (apps/workspace/e2e/personas.spec.ts). */
const GREETING = /^(Welcome back|Good (morning|afternoon|evening)(, .+)?)$/;
/** Text a level-1 heading shows when a page failed (apps/workspace/e2e/p4/no-sideways-scroll.spec.ts). */
const FAILED_PAGE = /not found|404|did not open|access yet|went wrong|could not load/i;

/** The portal is the app's sibling origin: app.<host> becomes portal.<host>. */
function portalOrigin(appBase: string): string {
  return appBase.replace('//app.', '//portal.');
}

/** Opens the route; its heading is visible and not an error; the network settles; nothing scrolls sideways. */
async function expectPageOpens(page: Page, route: string): Promise<void> {
  await page.goto(route);
  const heading = page.getByRole('heading', { level: 1 }).first();
  await expect(heading).toBeVisible();
  await expect(heading).not.toHaveText(FAILED_PAGE);
  await page.waitForLoadState('networkidle');
  await fits(page);
}

test('browser smoke: a staff member signs in through ZITADEL and signs out', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    // This flow proves the login form even when another spec saved an accountant session.
    const who = await signInAs(browser, appBase, 'accountant', { fresh: true });
    opened.push(who);
    const page = who.page;
    const appOrigin = new URL(appBase).origin;
    await expect(page).toHaveURL(`${appOrigin}/`);
    await expect(page.getByRole('heading', { name: GREETING })).toBeVisible();
    const backOnApp = page.waitForRequest(
      (req) => req.isNavigationRequest() && req.url() === `${appOrigin}/`,
    );
    await page.getByRole('button', { name: 'Sign out' }).click();
    await backOnApp;
    await expect(page).toHaveURL((url) => url.origin !== appOrigin, { timeout: 30_000 });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('browser smoke: a memo is submitted and rejected from the Inbox', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const title = `Browser smoke ${test.info().project.name} ${new Date().toISOString()}`;
    let reason = '';
    await test.step('sales submits a memo for the Founder', async () => {
      const sales = await signInAs(browser, appBase, 'sales');
      opened.push(sales);
      await createDraftMemo(sales.page, { title, recommenders: [], approver: 'Dev Founder' });
      reason = (await readPreviewSteps(sales.page))[0]?.reason ?? '';
      await submitMemo(sales.page);
    });
    await test.step('the Founder rejects it from the Inbox', async () => {
      const boss = await signInAs(browser, appBase, 'founder');
      opened.push(boss);
      const page = boss.page;
      await page.goto('/inbox');
      await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
      await openFromInbox(page, title, reason);
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Reject request' });
      await expect(dialog).toBeVisible();
      await dialog
        .getByLabel('Reason for rejection', { exact: true })
        .fill('Rejected by the browser smoke spec.');
      await dialog.locator('footer').getByRole('button', { name: 'Reject', exact: true }).click();
      await page.waitForURL(/\/inbox\?decided=reject/, { timeout: 30_000 });
      await expect(page.getByText('The request was rejected.')).toBeVisible();
      await expect(inboxRow(page, title)).toHaveCount(0);
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test.describe("browser smoke: the Founder's screens", () => {
  let founder: Signed;

  test.beforeAll(async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  });

  test.afterAll(async () => {
    await founder?.context.close();
  });

  test('browser smoke: the Overview opens', async () => {
    test.setTimeout(60_000);
    await founder.page.goto('/');
    await expect(founder.page.getByRole('heading', { name: GREETING })).toBeVisible();
    await founder.page.waitForLoadState('networkidle');
    await fits(founder.page);
  });

  test('browser smoke: the notifications panel opens', async () => {
    test.setTimeout(60_000);
    await founder.page.goto('/');
    await founder.page.waitForLoadState('networkidle');
    await founder.page.getByRole('button', { name: /^Notifications/ }).click();
    await expect(founder.page.getByRole('region', { name: 'Notifications panel' })).toBeVisible();
    await founder.page.keyboard.press('Escape');
  });

  test('browser smoke: a lead opens and a note can be typed', async () => {
    test.setTimeout(90_000);
    await expectPageOpens(founder.page, '/leads');
    await founder.page
      .getByRole('table', { name: 'Leads' })
      .locator('tbody')
      .getByRole('link')
      .first()
      .click();
    await founder.page.waitForURL(/\/leads\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await founder.page.waitForLoadState('networkidle');
    const note = founder.page.getByRole('region', { name: 'Log activity' });
    await expect(note).toBeVisible();
    await note.getByRole('radio', { name: 'Note' }).click();
    await note.getByLabel('What it was about').fill('Browser smoke check');
    await expect(note.getByLabel('What it was about')).toHaveValue('Browser smoke check');
  });

  test('browser smoke: time can be typed on Timesheets', async () => {
    test.setTimeout(60_000);
    await expectPageOpens(founder.page, '/timesheets');
    const entry = founder.page.getByRole('region', { name: 'Log time' });
    await expect(entry).toBeVisible();
    await entry.getByLabel('Description').fill('Browser smoke check');
    await expect(entry.getByLabel('Description')).toHaveValue('Browser smoke check');
    await expect(entry.getByRole('button', { name: 'Save draft' })).toBeVisible();
  });

  test('browser smoke: the sales lists open', async () => {
    test.setTimeout(120_000);
    for (const route of ['/quotations', '/sales-orders', '/invoices', '/payments'])
      await test.step(route, () => expectPageOpens(founder.page, route));
  });

  test('browser smoke: the purchasing and payables lists open', async () => {
    test.setTimeout(120_000);
    for (const route of [
      '/procurement/requests',
      '/procurement/orders',
      '/payables/bills',
      '/vendors',
    ])
      await test.step(route, () => expectPageOpens(founder.page, route));
  });
});

test('browser smoke: the customer portal home opens', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const customer = await signInAs(browser, portalOrigin(appBase), 'customer');
    opened.push(customer);
    await expectPageOpens(customer.page, '/');
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('browser smoke: the vendor portal home opens', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const vendor = await signInAs(browser, portalOrigin(appBase), 'vendor');
    opened.push(vendor);
    await expectPageOpens(vendor.page, '/vendor');
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
