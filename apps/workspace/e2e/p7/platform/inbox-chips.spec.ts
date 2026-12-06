import { expect, test } from '@playwright/test';

import {
  createDraftMemo,
  inboxRow,
  openFromInbox,
  readPreviewSteps,
  signInAs,
  submitMemo,
  type Signed,
} from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

/**
 * X-U03: the type chips above the Inbox list. Sales submits a memo for the Founder; the Founder's Inbox shows
 * `All <n>` pressed and a `Memos <n>` chip, the chip filters the list through the URL, and `All` clears it. Counts
 * change with other specs running at the same time, so they are matched as `\d+`. The Founder rejects the memo at
 * the end, so no pending request is left behind.
 */
test('p7 inbox chips: a chip filters the inbox and All clears it', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const title = `Inbox chips e2e ${new Date().toISOString()}`;
  const opened: Signed[] = [];

  try {
    const sales = await signInAs(browser, appBase, 'sales');
    opened.push(sales);

    const reason = await test.step('sales submits a memo naming the Founder', async () => {
      await createDraftMemo(sales.page, { title, recommenders: [], approver: 'Dev Founder' });
      const steps = await readPreviewSteps(sales.page);
      await submitMemo(sales.page);
      return steps[0]?.reason ?? '';
    });

    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const page = founder.page;

    await test.step('the Founder sees the chips with All pressed', async () => {
      // Search for the unique title, so other pending requests on a shared stack cannot push the row off page 1.
      await page.goto(`/inbox?q=${encodeURIComponent(title)}`);
      // A new request reaches the inbox shortly after the submit; wait for it once.
      await expect(async () => {
        await page.reload();
        await expect(inboxRow(page, title)).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
      const chips = page.getByRole('group', { name: 'Request types' });
      await expect(chips).toBeVisible();
      await expect(chips.getByRole('button', { name: /^All \d+$/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(chips.getByRole('button', { name: /^Memos \d+$/ })).toBeVisible();
    });

    await test.step('the Memos chip filters the list, and All clears it', async () => {
      const chips = page.getByRole('group', { name: 'Request types' });
      const memos = chips.getByRole('button', { name: /^Memos \d+$/ });
      await memos.click();
      await expect(page).toHaveURL(/documentType=test_memo/);
      await expect(memos).toHaveAttribute('aria-pressed', 'true');
      await expect(inboxRow(page, title)).toBeVisible();

      await chips.getByRole('button', { name: /^All \d+$/ }).click();
      await expect(page).not.toHaveURL(/documentType/);
      await expect(inboxRow(page, title)).toBeVisible();

      const sha = (process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);
      await captureBoth(page, `x-u03-inbox-chips-${sha}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await test.step('the Founder rejects the memo', async () => {
      await openFromInbox(page, title, reason);
      await page.getByRole('button', { name: 'Reject', exact: true }).click();
      const rejection = page.getByRole('dialog', { name: 'Reject request' });
      await rejection
        .getByLabel('Reason for rejection', { exact: true })
        .fill('Rejected by the inbox chips spec.');
      await rejection
        .locator('footer')
        .getByRole('button', { name: 'Reject', exact: true })
        .click();
      await page.waitForURL(/\/inbox\?decided=reject/, { timeout: 30_000 });
      await expect(inboxRow(page, title)).toHaveCount(0);
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
