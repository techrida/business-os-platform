import { expect, test } from '@playwright/test';
import { signInAs, type Signed } from './helpers/memo-flow';
import { pickFromCombobox } from './helpers/fixture-flow';
import { chooseOption, selectByLabel } from './helpers/select';
import { projectId, captureBoth } from './helpers/p5-project';

test.describe.configure({ mode: 'serial' });

test('sales submits half-day and hourly entries for department head and project manager approval', async ({
  browser,
  baseURL,
}) => {
  const id = projectId();
  test.skip(
    !id || !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires an active Phase 5 project with Sales on the team',
  );
  test.setTimeout(240_000);
  const opened: Signed[] = [];
  async function as(key: string) {
    const s = await signInAs(browser, baseURL!, key);
    opened.push(s);
    return s.page;
  }
  try {
    const finance = await as('finance');
    await finance.goto('/settings/cost-rates');
    const personBox = finance.getByRole('combobox', { name: 'Person', exact: true });
    await personBox.click();
    await personBox.fill('Dev Sales');
    await finance
      .getByRole('option')
      .filter({ has: finance.getByText('Dev Sales', { exact: true }) })
      .first()
      .click();
    await expect(finance.getByRole('button', { name: 'Add rate' })).toBeVisible();
    if (await finance.getByRole('heading', { name: 'No rates yet' }).isVisible()) {
      await finance.getByRole('button', { name: 'Add rate' }).click();
      const dialog = finance.getByRole('dialog');
      await dialog.getByLabel('Hourly cost rate').fill('125');
      await dialog.getByRole('button', { name: 'Add rate' }).click();
      await expect(dialog).toBeHidden();
    }
    const pm = await as('founder');
    await pm.goto('/projects/' + id);
    const name = await pm.getByRole('heading', { level: 1 }).innerText();
    const sales = await as('sales');
    const marker = 'Implementation ' + Date.now();
    await sales.goto('/timesheets');
    for (const unit of ['half_day', 'hours']) {
      await pickFromCombobox(sales, 'Project', name, name);
      await chooseOption(selectByLabel(sales, 'Unit'), unit);
      if (unit === 'hours') await sales.getByLabel('Quantity').fill('2.5');
      await sales.getByLabel('Description', { exact: true }).fill(marker + ' ' + unit);
      await sales.getByRole('button', { name: 'Save draft' }).click();
      const row = sales.getByRole('row').filter({ hasText: marker + ' ' + unit });
      await expect(row).toContainText(unit === 'hours' ? '2.50 h' : '4.00 h');
      // Saving swaps in a fresh Log time form; typing before the swap lands in the form that is about to go.
      await expect(sales.getByLabel('Description', { exact: true })).toHaveValue('');
      await expect(sales.getByRole('combobox', { name: 'Project', exact: true })).toBeEnabled();
    }
    for (const row of await sales.getByRole('row').filter({ hasText: marker }).all())
      await row.getByRole('checkbox').check();
    await sales.getByRole('button', { name: 'Submit for approval' }).click();
    const rows = sales.getByRole('row').filter({ hasText: marker });
    for (const [approver, status] of [
      [await as('saleshead'), 'Line manager approved'],
      [pm, 'Approved'],
    ] as const) {
      await approver.goto('/timesheets?tab=approvals');
      const requests = approver.getByRole('row').filter({ hasText: marker });
      await expect(requests).toHaveCount(2);
      for (const row of await requests.all()) await row.getByRole('checkbox').check();
      await approver.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(async () => {
        await sales.reload();
        await expect(rows.getByText(status, { exact: true })).toHaveCount(2, { timeout: 1500 });
      }).toPass({ timeout: 20_000 });
    }
    await captureBoth(sales, '15-timesheets-approved');
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
