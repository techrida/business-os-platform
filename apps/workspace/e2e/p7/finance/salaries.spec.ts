// Salary structures and protected salaries (P7 F29, B1): the Founder creates a component and a salary structure, sends
// one salary change for approval; Finance sees the Salary change request in the Inbox under the Payroll chip; a user
// without the salary keys is refused at /payroll/employees. The salary list shows no amount.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';

function suffix(): string {
  return Array.from({ length: 4 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');
}

test('a salary change waits for Finance and the Founder', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const r = suffix();
  const R = r.toUpperCase();
  const code = `BAS_${R}`;
  const componentName = `Basic salary ${r}`;
  const structureName = `Staff A ${r}`;

  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;

    await test.step('the Founder creates a payroll component', async () => {
      await page.goto('/payroll/components');
      await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
      await page.getByRole('button', { name: 'New component', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Code', { exact: true }).fill(code);
      await dialog.getByLabel('Name', { exact: true }).fill(componentName);
      await chooseOption(selectByLabel(dialog, 'Kind'), 'earning');
      await chooseOption(selectByLabel(dialog, 'Worked out by'), 'fixed');
      await dialog.getByRole('button', { name: 'Add component', exact: true }).click();
      await expect(dialog.getByText(`${code} added.`)).toBeVisible({ timeout: 30_000 });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(dialog).toBeHidden();
    });

    await test.step('the Founder creates a salary structure', async () => {
      await page.goto('/payroll/structures');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Salary structures' }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'New structure', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Name', { exact: true }).fill(structureName);
      const checkbox = dialog.getByRole('checkbox', { name: `${code} ${componentName}` });
      await checkbox.click();
      const checkboxName = await checkbox
        .locator('xpath=following-sibling::input[@name][1]')
        .getAttribute('name');
      const componentIndex = /component:(\d+):componentId/.exec(checkboxName ?? '')?.[1];
      expect(componentIndex, 'selected component has a matching amount field').toBeDefined();
      await dialog
        .locator(`input[name="component:${componentIndex}:defaultAmount"]`)
        .fill('20000.00');
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });
      await expect(
        page
          .getByRole('table', { name: 'Salary structures' })
          .getByRole('row')
          .filter({ hasText: structureName }),
      ).toBeVisible();
    });

    await test.step('the Founder sends a salary change for approval', async () => {
      await page.goto('/payroll/employees?hasSalary=false');
      await expect(page.getByRole('heading', { level: 1, name: 'Salaries' })).toBeVisible();
      // The list holds no amount column.
      await expect(page.getByRole('columnheader', { name: /amount/i })).toHaveCount(0);
      const links = page
        .getByRole('table', { name: 'Salaries' })
        .locator('tbody a[href^="/payroll/employees/"]');
      await expect(links.first()).toBeVisible();
      const hrefs = await links.evaluateAll((els) =>
        els.map((el) => el.getAttribute('href') ?? ''),
      );
      let opened = false;
      for (const href of hrefs) {
        await page.goto(href);
        const change = page.getByRole('button', { name: 'Change salary', exact: true });
        if (await change.isVisible().catch(() => false)) {
          opened = true;
          break;
        }
      }
      if (!opened) throw new Error('no employee without a salary or a waiting change');
      await page.getByRole('button', { name: 'Change salary', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await chooseOption(selectByLabel(dialog, 'Salary structure'), { label: structureName });
      await dialog.getByLabel(`${code} ${componentName}`, { exact: true }).fill('123456.78');
      await dialog.getByLabel('Reason', { exact: true }).fill('Promotion');
      await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });
      await expect(
        page.getByRole('heading', { level: 2, name: 'Waiting for approval' }),
      ).toBeVisible();
    });
  } finally {
    await founder.context.close();
  }

  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/inbox');
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Payroll \d+$/ }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /^Salary change: / }).first()).toBeVisible();
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = sales;
    await page.goto('/payroll/employees');
    await expect(
      page.getByText('Your roles do not include salaries.', { exact: true }),
    ).toBeVisible();
  } finally {
    await sales.context.close();
  }
});
