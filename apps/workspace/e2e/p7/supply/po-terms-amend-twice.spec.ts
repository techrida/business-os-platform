// Purchase order terms and the amend-twice hand check W1H-3 (unit S04) against the real stack, on the fixture draft
// PO-QA-P7-S04 (.github/qa/demo-data-p7.sql, supply section). The first run issues it with terms; every run then
// amends it twice, lowering the price by 1.00 each time (applied at once, no approver), closing the dialog between
// the two. So the spec runs again on the same stack.
import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';

const NUMBER = 'PO-QA-P7-S04';

/** `79,646.02` minus 1.00 as plain text, in whole paise so no float rounding creeps in. */
function lessOne(shown: string): string {
  const [whole = '0', fraction = ''] = shown.replace(/,/g, '').trim().split('.');
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2)) - 100n;
  return `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`;
}

test('issues a purchase order with terms and amends it twice', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;
    await page.goto(`/procurement/orders?q=${encodeURIComponent(NUMBER)}`);
    await page.getByRole('link', { name: NUMBER }).first().click();
    await expect(page.getByRole('heading', { name: 'Lines' })).toBeVisible();

    const issue = page.getByRole('button', { name: 'Issue purchase order' });
    if (await issue.isVisible()) {
      await issue.click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('textbox', { name: 'Terms and conditions' })
        .fill('Deliver to the Teku warehouse.');
      await dialog.getByRole('button', { name: 'Issue purchase order' }).click();
      // The action's reply re-renders the page as issued. The Issue button goes, and its dialog with it, so the
      // dialog's done text is never on screen (as in p4/qa-fixtures.spec.ts).
      await expect(issue).toHaveCount(0, { timeout: 30_000 });
      await expect(dialog).toBeHidden();
    }
    await expect(page.getByText('Deliver to the Teku warehouse.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Terms and conditions' })).toBeVisible();

    for (const n of [1, 2]) {
      await page.getByRole('button', { name: 'Amend order' }).click();
      const dialog = page.getByRole('dialog');
      const price = dialog.getByLabel('Unit price').first();
      await price.fill(lessOne(await price.inputValue()));
      await dialog.getByRole('textbox', { name: 'Reason' }).fill(`P7 amend ${n}`);
      await dialog.getByRole('button', { name: 'Submit amendment' }).click();
      await expect(
        dialog.getByText(/The changes were applied\. Version \d+ was issued\./),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    await expect(page.getByText('Remaining value')).toBeVisible();
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
