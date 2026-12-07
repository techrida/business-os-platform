// Staff see the vendor's answer on a QA purchase order (unit S07): the panel shows the state of the current version,
// and while it waits a purchasing user can open the record dialog. Escape closes it, so nothing is recorded.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

test("staff see the vendor's answer on the purchase order", async ({ browser, baseURL }) => {
  const poId = process.env.BOS_E2E_PO_ID;
  expect(poId, 'BOS_E2E_PO_ID is set by .github/qa/export-ids.sh').toBeTruthy();
  const appBase = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, appBase, 'procurement');
  try {
    await page.goto(`/procurement/orders/${poId}`);
    const panel = page.getByRole('region', { name: 'Vendor acknowledgement' });
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/Awaiting acknowledgement|Acknowledged v/)).toBeVisible();

    const record = panel.getByRole('button', { name: 'Record acknowledgement' });
    if (await panel.getByText('Awaiting acknowledgement').isVisible()) {
      await record.click();
      const dialog = page.getByRole('dialog', { name: 'Record acknowledgement' });
      await expect(dialog).toBeVisible();
      for (const label of ['Answer', 'Promised date', 'Note', 'Proof']) {
        await expect(dialog.getByText(label, { exact: true }).first()).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});
