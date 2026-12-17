// Payroll setup (P7 F28): the Founder defines components and a band table, runs a test calculation, sees a
// refused version, and both setup pages fit a phone. QA repeats specs and nothing is deleted, so each run uses
// its own code suffix and asserts only its own rows.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

function kathmanduDay(offsetDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );
}

function suffix(): string {
  return Array.from({ length: 4 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');
}

test('an accountant defines components and a band table and runs a test calculation', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const r = suffix();
  const R = r.toUpperCase();
  const today = kathmanduDay();
  const tomorrow = kathmanduDay(1);
  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;

    await test.step('define a band table', async () => {
      await page.goto('/payroll/tables');
      await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
      await page.getByRole('button', { name: 'New band table', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Key', { exact: true }).fill(`tax_${r}`);
      await fillDateField(page, 'Starts on', today);
      const from = dialog.getByLabel('From', { exact: true });
      const to = dialog.getByLabel('To', { exact: true });
      const rate = dialog.getByLabel('Rate %', { exact: true });
      const fixed = dialog.getByLabel('Fixed', { exact: true });
      await from.nth(0).fill('0.00');
      await to.nth(0).fill('500000.00');
      await rate.nth(0).fill('1');
      await fixed.nth(0).fill('0.00');
      await dialog.getByRole('button', { name: 'Add band', exact: true }).click();
      await from.nth(1).fill('500000.00');
      await to.nth(1).fill('700000.00');
      await rate.nth(1).fill('10');
      await fixed.nth(1).fill('5000.00');
      await dialog.getByRole('button', { name: 'Add band', exact: true }).click();
      await from.nth(2).fill('700000.00');
      await rate.nth(2).fill('20');
      await fixed.nth(2).fill('25000.00');
      await dialog.getByRole('button', { name: 'Save table', exact: true }).click();
      await expect(dialog.getByRole('status')).toBeVisible();
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(dialog).toBeHidden();
      const panel = page
        .getByRole('region', { name: `tax_${r}` })
        .filter({ has: page.getByRole('table', { name: `Band tables for tax_${r}` }) })
        .first();
      await expect(panel).toBeVisible();
      await expect(panel.getByText('Everyone', { exact: true })).toBeVisible();
      await expect(panel.getByText('Open', { exact: true })).toBeVisible();
      await expect(panel.getByText('Example', { exact: true })).toBeVisible();
    });

    async function addComponent(options: {
      code: string;
      name: string;
      kind: 'earning' | 'deduction';
      calc: 'fixed' | 'formula' | 'table';
      formula?: string;
      params?: string;
    }): Promise<void> {
      await page.getByRole('button', { name: 'New component', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Code', { exact: true }).fill(options.code);
      await dialog.getByLabel('Name', { exact: true }).fill(options.name);
      await chooseOption(selectByLabel(dialog, 'Kind'), options.kind);
      await chooseOption(selectByLabel(dialog, 'Worked out by'), options.calc);
      await fillDateField(page, 'Starts on', today);
      if (options.formula !== undefined) {
        await dialog.getByRole('textbox', { name: 'Formula', exact: true }).fill(options.formula);
      }
      if (options.params !== undefined) {
        await dialog.getByLabel('Parameters', { exact: true }).fill(options.params);
      }
      await dialog.getByRole('button', { name: 'Add component', exact: true }).click();
      await expect(dialog.getByText(`${options.code} added.`)).toBeVisible();
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page
          .getByRole('table', { name: 'Payroll components' })
          .getByRole('row')
          .filter({ has: page.getByRole('cell', { name: options.code, exact: true }) }),
      ).toBeVisible();
    }

    await test.step('define three components', async () => {
      await page.goto('/payroll/components');
      await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
      await addComponent({
        code: `BASIC_${R}`,
        name: `Basic ${r}`,
        kind: 'earning',
        calc: 'fixed',
      });
      await addComponent({
        code: `HRA_${R}`,
        name: `House rent ${r}`,
        kind: 'earning',
        calc: 'formula',
        formula: `round(BASIC_${R} * pct / 100, 2)`,
        params: 'pct = 40',
      });
      await addComponent({
        code: `TAX_${R}`,
        name: `Income tax ${r}`,
        kind: 'deduction',
        calc: 'table',
        formula: `round(band(tax_${r}, (BASIC_${R} + HRA_${R}) * 12) / 12, 2)`,
      });
      const table = page.getByRole('table', { name: 'Payroll components' });
      for (const code of [`BASIC_${R}`, `HRA_${R}`, `TAX_${R}`]) {
        await expect(
          table
            .getByRole('row')
            .filter({ has: page.getByRole('cell', { name: code, exact: true }) })
            .getByText('Example', { exact: true }),
        ).toBeVisible();
      }
    });

    await test.step('run a test calculation', async () => {
      await page.getByRole('button', { name: 'Test calculation', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await fillDateField(page, 'Date', today);
      await dialog.getByLabel(`BASIC_${R} Basic ${r}`, { exact: true }).fill('50000');
      await dialog.getByRole('button', { name: 'Calculate', exact: true }).click();
      const result = dialog.getByRole('table', { name: 'Test calculation result' });
      await expect(result).toBeVisible();
      await expect(result.getByRole('row').filter({ hasText: `HRA_${R}` })).toContainText(
        '20,000.00',
      );
      await expect(result.getByRole('row').filter({ hasText: `TAX_${R}` })).toContainText(
        '4,416.67',
      );
      await expect(
        dialog.getByText('Uses example settings that the accountant has not signed off yet.'),
      ).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toBeHidden();
    });

    await test.step('refuse a version with an unknown name', async () => {
      const table = page.getByRole('table', { name: 'Payroll components' });
      const hraRow = table
        .getByRole('row')
        .filter({ has: page.getByRole('cell', { name: `HRA_${R}`, exact: true }) });
      await hraRow.getByRole('button', { name: 'New version', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await fillDateField(page, 'Starts on', tomorrow);
      await dialog
        .getByRole('textbox', { name: 'Formula', exact: true })
        .fill(`round(BASIC_${R} * pct / 100, 2) + nope`);
      await dialog.getByRole('button', { name: 'Save version', exact: true }).click();
      await expect(dialog.getByText(/Unknown name nope/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(
        hraRow.getByText(`round(BASIC_${R} * pct / 100, 2)`, { exact: true }),
      ).toBeVisible();
    });
  } finally {
    await founder.context.close();
  }
});

test('payroll setup pages fit a phone', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/payroll/components');
    await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
    await fits(page);
    await capture(page, 'f28-components');
    await page.goto('/payroll/tables');
    await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
    await fits(page);
    await capture(page, 'f28-tables');
  } finally {
    await founder.context.close();
  }
});
