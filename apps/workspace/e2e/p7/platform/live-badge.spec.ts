import { expect, test, type Page } from '@playwright/test';

import {
  createDraftMemo,
  openFromInbox,
  signInAs,
  submitMemo,
  type Signed,
} from '../../helpers/memo-flow';

/**
 * X-C17: the live badge. Sales submits a memo naming the Founder; the Founder's Inbox badge rises within 2 s with no
 * navigation in the Founder's page (the server push, not the 90 s poll). The Founder rejects it; the Sales bell rises
 * within 2 s the same way. Run with --workers=1: another spec deciding for the Founder at the same time would move
 * the count. The Founder rejects at the end, so no pending request is left behind.
 */

/** The digits on the sidebar's Inbox link, or 0 when it shows no badge. */
async function inboxBadge(page: Page): Promise<number> {
  const text = await page
    .locator('#app-navigation a[href="/inbox"]')
    .first()
    .evaluate((link) => link.lastElementChild?.textContent ?? '');
  return /^\d+$/.test(text) ? Number(text) : 0;
}

const badgeOf = (page: Page) =>
  page.locator('#app-navigation a[href="/inbox"]').first().locator(':scope > :last-child');

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ });

/** The unread count in the bell's accessible name (`Notifications, 3 unread`), or 0 for plain `Notifications`. */
async function unread(page: Page): Promise<number> {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).innerText());
  const match = /Notifications, (\d+) unread/.exec(name);
  return match ? Number(match[1]) : 0;
}

test('p7 live badge: badges update within 2 s of a submit and of a decision', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const title = `Live badge e2e ${new Date().toISOString()}`;
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    await founder.page.goto('/');
    await founder.page.waitForLoadState('networkidle');
    const before = await inboxBadge(founder.page);

    const sales = await signInAs(browser, appBase, 'sales');
    opened.push(sales);

    await test.step("a submit raises the approver's Inbox badge within 2 s", async () => {
      await createDraftMemo(sales.page, { title, recommenders: [], approver: 'Dev Founder' });
      await submitMemo(sales.page);
      await expect(badgeOf(founder.page)).toHaveText(String(before + 1), { timeout: 2_000 });
    });

    await sales.page.goto('/');
    await sales.page.waitForLoadState('networkidle');
    const unreadBefore = await unread(sales.page);

    await test.step("a decision raises the requester's bell within 2 s", async () => {
      const page = founder.page;
      await openFromInbox(page, title, '');
      const rejection = page.getByRole('dialog', { name: 'Reject request' });
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      await rejection
        .getByLabel('Reason for rejection', { exact: true })
        .fill('Rejected by the live badge spec.');
      await rejection
        .locator('footer')
        .getByRole('button', { name: 'Reject', exact: true })
        .click();
      await page.waitForURL(/\/inbox\?decided=reject/, { timeout: 30_000 });

      await expect(bell(sales.page)).toHaveAccessibleName(
        `Notifications, ${unreadBefore + 1} unread`,
        { timeout: 2_000 },
      );
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
