import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import {
  createDraftMemo,
  inboxRow,
  openFromInbox,
  readPreviewSteps,
  signInAs,
  submitMemo,
  type Signed,
} from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

// The daily actions of US-708 on a touch screen, run by the projects `phone` (390 px) and `tablet` (834 px) only.
// Each screen must fit (no sideways scroll) and its buttons must be at least 44 px tall.
// The Inbox test rejects at the end so it leaves no pending request.
// Lists and portals are checked by apps/workspace/e2e/p4/no-sideways-scroll.spec.ts.

/** The project's screen is a touch screen: the CSS touch rules apply. */
async function expectTouchScreen(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true);
}

/** The control is on the page and at least 44 px tall (and wide, when `square`). */
async function expectThumbSize(target: Locator, square?: boolean): Promise<void> {
  await expect(target).toBeVisible();
  // The dialog enters at scale .97. Measure the settled hit target, not an animation frame.
  await expect
    .poll(async () => (await target.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(44);
  if (square === true)
    await expect
      .poll(async () => (await target.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(44);
}

/** The element lies inside the window, left and right. */
async function expectInsideWindow(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  const width = page.viewportSize()!.width;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
}

/** Evidence file name: x-m02-<screen>-<project>. */
function shot(screen: string): string {
  return `x-m02-${screen}-${test.info().project.name}`;
}

/** Signs in through signInAs, then opens a context with the project's screen and touch settings and the same cookies. */
async function signInOnDevice(browser: Browser, appBase: string, key: string): Promise<Signed> {
  // signInAs makes a plain desktop context; the phone and tablet settings apply only to a context made with them.
  const signed = await signInAs(browser, appBase, key);
  const storageState = await signed.context.storageState();
  await signed.context.close();
  const use = test.info().project.use;
  const context = await browser.newContext({
    baseURL: appBase,
    storageState,
    viewport: use.viewport ?? null,
    ...(use.deviceScaleFactor !== undefined ? { deviceScaleFactor: use.deviceScaleFactor } : {}),
    ...(use.isMobile !== undefined ? { isMobile: use.isMobile } : {}),
    ...(use.hasTouch !== undefined ? { hasTouch: use.hasTouch } : {}),
  });
  const page = await context.newPage();
  return { context, page, reused: signed.reused };
}

/** The page is exactly the project's width and nothing is wider than it. */
async function expectFitsWidth(page: Page): Promise<void> {
  const width = page.viewportSize()!.width;
  expect([390, 834]).toContain(width);
  await fits(page);
  // On a mobile screen `innerWidth`, which `fits` uses, can grow with wide content; the project width cannot.
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scroll).toBeLessThanOrEqual(width);
}

test('phone pass: a request is decided from the inbox on a touch screen', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const title = `Phone pass ${test.info().project.name} ${new Date().toISOString()}`;
    let reason = '';

    await test.step('sales submits a memo for the Founder', async () => {
      // Its context is a plain desktop one (memo-flow.ts): writing a memo is not a phone job.
      const sales = await signInAs(browser, appBase, 'sales');
      opened.push(sales);
      await createDraftMemo(sales.page, { title, recommenders: [], approver: 'Dev Founder' });
      reason = (await readPreviewSteps(sales.page))[0]?.reason ?? '';
      await submitMemo(sales.page);
    });

    const founder = await signInOnDevice(browser, appBase, 'founder');
    opened.push(founder);
    const page = founder.page;

    await test.step('the inbox fits', async () => {
      await expectTouchScreen(page);
      await page.goto('/inbox');
      await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectFitsWidth(page);
      await capture(page, shot('inbox'));
    });

    await test.step('the request fits and its decisions take a thumb', async () => {
      await openFromInbox(page, title, reason);
      await expectFitsWidth(page);
      for (const label of ['Approve', 'Return for changes', 'Reject']) {
        await expectThumbSize(page.getByRole('button', { name: label, exact: true }));
      }
      await capture(page, shot('approval'));
    });

    await test.step('rejecting in the dialog works on a touch screen', async () => {
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Reject request' });
      await expect(dialog).toBeVisible();
      await expectInsideWindow(page, dialog);
      await dialog
        .getByLabel('Reason for rejection', { exact: true })
        .fill('Rejected by the phone pass spec.');
      const send = dialog.locator('footer').getByRole('button', { name: 'Reject', exact: true });
      await expectThumbSize(send);
      await expectThumbSize(dialog.getByRole('button', { name: 'Cancel' }));
      await capture(page, shot('reject-dialog'));
      await send.click();
      await page.waitForURL(/\/inbox\?decided=reject/, { timeout: 30_000 });
      await expect(page.getByText('The request was rejected.')).toBeVisible();
      await expect(inboxRow(page, title)).toHaveCount(0);
      await expectFitsWidth(page);
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('phone pass: the notifications panel opens inside the screen', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInOnDevice(browser, appBase, 'founder');
    opened.push(founder);
    const page = founder.page;
    await expectTouchScreen(page);
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const bell = page.getByRole('button', { name: /^Notifications/ });
    await expectThumbSize(bell, true);
    await bell.click();

    const panel = page.getByRole('region', { name: 'Notifications panel' });
    await expect(panel).toBeVisible();
    await expectInsideWindow(page, panel);
    await expectFitsWidth(page);
    await capture(page, shot('notifications'));
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('phone pass: a note can be written on a lead', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInOnDevice(browser, appBase, 'founder');
    opened.push(founder);
    const page = founder.page;
    await expectTouchScreen(page);
    await page.goto('/leads');
    await expect(page.getByRole('heading', { level: 1, name: 'Leads' })).toBeVisible();

    await page
      .getByRole('table', { name: 'Leads' })
      .locator('tbody tr')
      .first()
      .getByRole('link')
      .first()
      .click();
    await page.waitForURL(/\/leads\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await page.waitForLoadState('networkidle');

    const note = page.getByRole('region', { name: 'Log activity' });
    await expect(note).toBeVisible();
    await note.getByRole('radio', { name: 'Note' }).click();
    await expectThumbSize(note.getByRole('radio', { name: 'Note' }));
    await note.getByLabel('What it was about').fill('Phone pass check');
    await expectThumbSize(note.getByRole('button', { name: 'Log activity' }));
    await expectFitsWidth(page);
    await capture(page, shot('lead-note'));
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('phone pass: time can be entered on Timesheets', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInOnDevice(browser, appBase, 'founder');
    opened.push(founder);
    const page = founder.page;
    await expectTouchScreen(page);
    await page.goto('/timesheets');
    await expect(page.getByRole('heading', { level: 1, name: 'Timesheets' })).toBeVisible();
    await page.waitForLoadState('networkidle');

    const entry = page.getByRole('region', { name: 'Log time' });
    await expect(entry).toBeVisible();
    const description = entry.getByLabel('Description');
    // No zoom on focus: the as-built rule of field.module.css.
    expect(
      await description.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    ).toBeGreaterThanOrEqual(16);
    await expectThumbSize(entry.getByRole('button', { name: 'Save draft' }));
    await expectFitsWidth(page);
    await capture(page, shot('timesheet'));
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
