import { expect, test } from '@playwright/test';

import { idFromUrl } from '../helpers/fixture-flow';
import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { loadPersonas } from '../helpers/personas';
import { chooseOption, selectByLabel } from '../helpers/select';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/** Times confirming fresh one-unit receipts from the seeded S26 timing order. */
export async function confirmReceiptTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const key = loadPersonas().some((entry) => entry.key === 'warehouse') ? 'warehouse' : 'founder';
  const signed = await signInAs(browser, appBase, key);
  const { page } = signed;
  try {
    await page.goto('/procurement/orders?q=PO-QA-S26-T');
    await page.getByRole('link', { name: 'PO-QA-S26-T', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Lines' })).toBeVisible();
    const orderId = idFromUrl(page);
    const issue = page.getByRole('button', { name: 'Issue purchase order', exact: true });
    if (await issue.isVisible()) {
      try {
        await issue.click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Issue purchase order', exact: true }).click();
        await expect(issue).toHaveCount(0, { timeout: 30_000 });
      } catch (error) {
        // The three timing parts can start together. If another part issued the shared order first,
        // reload that issued state; otherwise let the issue failure fail this part.
        await page.reload();
        await expect(page.getByRole('button', { name: 'Issue purchase order', exact: true })).toHaveCount(
          0,
          { timeout: 30_000 },
        );
        void error;
      }
    }

    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await page.goto(`/procurement/receipts/new?po=${encodeURIComponent(orderId)}`);
      await page.waitForLoadState('networkidle');
      await chooseOption(selectByLabel(page, 'Warehouse'), { label: /MAIN/ });
      await chooseOption(selectByLabel(page, /Location \(line 1\)/), { label: /MAIN/ });
      await page.getByLabel('Quantity received (line 1)').fill('1');
      await page.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
      await expect(page).toHaveURL(/\/procurement\/receipts\/[0-9a-f-]{36}\?created=1$/);
      await page.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
      const dialog = page.getByRole('dialog');
      const confirm = dialog.getByRole('button', { name: 'Confirm receipt', exact: true });
      const inStock = page.getByText('In stock', { exact: true }).first();
      await timeAction('confirm-receipt', confirm, inStock, async () => {
        await expect(inStock).toBeVisible();
      });
    }
  } finally {
    await signed.context.close();
  }
}
