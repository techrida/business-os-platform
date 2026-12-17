// Period close browser check (P7 F25): runs on Sideline Ventures (founder2 / Max Profit, whose gl_books row is
// seeded live by .github/qa/demo-data-p7.sql) so Techrida Pvt. Ltd. stays in setup/trial for the trial-books specs
// (books, opening-balances, cash-flow, trial-balance). Two-person SoD remains covered by gl-periods.integration.test.ts.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('finance signs the checklist, hard closes a month and sees the year card', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const closer = await signInAs(browser, app, 'founder2');
  let closedPeriodName = '';
  try {
    const { page } = closer;
    await page.goto('/accounting/periods');
    await expect(page.getByRole('heading', { level: 1, name: 'Periods' })).toBeVisible();
    const empty = page.getByRole('heading', {
      name: 'No fiscal year yet. Create the first one to date documents into periods.',
    });
    const firstTable = page.getByRole('table').first();
    await expect(empty.or(firstTable)).toBeVisible();
    if (await empty.isVisible()) {
      await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
      await expect(firstTable).toBeVisible();
    }
    const rows = firstTable.locator('tbody tr');
    await expect(rows).toHaveCount(12);
    const firstRow = rows.first();
    closedPeriodName = (await firstRow.locator('td').first().innerText()).split('\n')[0]!.trim();
    await firstRow.getByRole('button', { name: 'Soft close', exact: true }).click();
    const softDialog = page.getByRole('dialog');
    await softDialog.getByRole('button', { name: 'Soft close', exact: true }).click();
    await expect(softDialog).toBeHidden();
    await expect(rows.first().getByText('Soft closed', { exact: true })).toBeVisible();

    // Soft close M12 as well so its checklist link is available for the year card.
    const lastRow = rows.last();
    await lastRow.getByRole('button', { name: 'Soft close', exact: true }).click();
    const softLast = page.getByRole('dialog');
    await softLast.getByRole('button', { name: 'Soft close', exact: true }).click();
    await expect(softLast).toBeHidden();
    await expect(rows.last().getByText('Soft closed', { exact: true })).toBeVisible();

    await page.goto('/accounting/close');
    await expect(page).toHaveURL(/\/accounting\/periods\/[0-9a-f-]+\/close$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Close checklist' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Checklist' });
    await expect(table).toBeVisible();
    const checklistRows = table.locator('tbody tr');
    await expect(checklistRows).toHaveCount(11);
    await expect(table).not.toContainText('No check installed');

    for (let index = 0; index < 11; index += 1) {
      const row = checklistRows.nth(index);
      const waive = row.getByRole('button', { name: 'Waive', exact: true });
      const sign = row.getByRole('button', { name: 'Sign', exact: true });
      if ((await waive.count()) > 0 && (await sign.isDisabled())) {
        await waive.click();
        const dialog = page.getByRole('dialog');
        await dialog
          .getByLabel('Reason', { exact: true })
          .fill('Checked and accepted for this month');
        await dialog.getByRole('button', { name: 'Waive', exact: true }).click();
        await expect(dialog).toBeHidden();
      } else {
        await sign.click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Sign', exact: true }).click();
        await expect(dialog).toBeHidden();
      }
    }

    const hardClose = page.getByRole('button', { name: 'Hard close', exact: true });
    await expect(hardClose).not.toHaveAttribute('aria-disabled', 'true');
    await hardClose.click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Reason you are closing it alone', { exact: true })
      .fill('Sole eligible closer on Sideline Ventures');
    await dialog.getByRole('button', { name: 'Hard close', exact: true }).click();
    await expect(dialog).toBeHidden();
    await captureBoth(page, 'f25-close-checklist');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);

    await page.goto('/accounting/periods');
    const hardClosedRow = page
      .getByRole('table')
      .first()
      .locator('tbody tr')
      .filter({ hasText: closedPeriodName });
    await expect(hardClosedRow.getByText('Hard closed', { exact: true })).toBeVisible();

    // M12's checklist shows the Year end card with Close the year blocked.
    const m12Row = page.getByRole('table').first().locator('tbody tr').last();
    await m12Row.getByRole('link', { name: 'Close checklist', exact: true }).click();
    const yearEnd = page.getByRole('region', { name: 'Year end' });
    await expect(yearEnd).toBeVisible();
    await yearEnd.getByRole('button', { name: 'Close the year', exact: true }).click();
    const yearDialog = page.getByRole('dialog');
    await expect(yearDialog).toContainText('Hard close every month of the year first.');
    await expect(
      yearDialog.getByRole('button', { name: 'Close the year', exact: true }),
    ).toBeDisabled();
  } finally {
    await closer.context.close();
  }
});
