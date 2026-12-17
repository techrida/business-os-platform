// Settings > People > Leave types and the leave balances page against the real stack (P7 unit H11, browser check
// E1): the Founder opens the current leave year when none exists, adds a leave type with a random key, gives it a
// monthly rule of 1.5 days, confirms the rule and activates the type, runs accrual for the latest whole BS month,
// and sees 1.5 days in that type's column on /leave/admin. The random key keeps reruns apart: a rerun of the same
// period still credits the new type.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const randomLetters = (count: number) =>
  Array.from({ length: count }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

/** Closes any Sonner toast sitting in the bottom-right corner so it cannot intercept table clicks. */
async function dismissToasts(page: Page): Promise<void> {
  const toasts = page.locator('li[data-sonner-toast]:not([data-removed="true"])');
  for (let attempt = 0; attempt < 10 && (await toasts.count()) > 0; attempt += 1) {
    const button = toasts.last().getByRole('button', { name: 'Dismiss' });
    await button.click({ timeout: 2_000, force: true }).catch(() => undefined);
    await page.waitForTimeout(100);
  }
  await expect(toasts).toHaveCount(0, { timeout: 6_000 });
}

test('configure a type, run accrual', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const letters = randomLetters(6);
  const typeName = `E2E leave ${letters}`;
  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;

    await test.step('open the current leave year when there is none', async () => {
      await page.goto('/settings/people/leave-types');
      await expect(page.getByRole('heading', { level: 1, name: 'Leave types' })).toBeVisible();
      if (await page.getByText('No leave year yet').isVisible()) {
        await page.getByRole('button', { name: 'Open leave year' }).click();
        await dialog(page, 'Open leave year').getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('table', { name: 'Leave years' })).toBeVisible();
      }
    });

    await test.step('add a leave type', async () => {
      await page.getByRole('button', { name: 'Add leave type' }).click();
      const add = dialog(page, 'Add leave type');
      await add.getByLabel('Key', { exact: true }).fill(`e2e_${letters}`);
      await add.getByLabel('Name', { exact: true }).fill(typeName);
      await add.getByRole('button', { name: 'Save' }).click();
      await expect(add).toHaveCount(0);
      await dismissToasts(page);
      await page.getByRole('link', { name: typeName }).click();
      await expect(page.getByRole('heading', { level: 1, name: typeName })).toBeVisible();
    });

    await test.step('add a monthly rule, confirm it and activate the type', async () => {
      await page.getByRole('button', { name: 'Add rule' }).click();
      const rule = dialog(page, 'Add rule');
      await fillDateField(page, 'From', '2000-01-01');
      await chooseOption(selectByLabel(rule, 'How days are earned'), { label: 'Each BS month' });
      await rule.getByLabel('Days earned', { exact: true }).fill('1.5');
      await rule.getByRole('button', { name: 'Save' }).click();
      await expect(rule).toHaveCount(0);
      const rules = page.getByRole('table', { name: 'Rules' });
      const addedRule = rules
        .getByRole('row')
        .filter({ has: page.getByText('Not confirmed', { exact: true }) });
      await expect(addedRule).toHaveCount(1);
      await dismissToasts(page);
      await addedRule.getByRole('button', { name: 'Confirm' }).click();
      await expect(rules.getByRole('cell', { name: 'Confirmed', exact: true })).toBeVisible();
      await dismissToasts(page);
      await page.getByRole('button', { name: 'Activate' }).click();
      await expect(page.getByText('Active', { exact: true })).toBeVisible();
    });

    await test.step('run accrual for the latest whole BS month', async () => {
      await page.goto('/leave/admin/accrual-runs');
      await expect(page.getByRole('heading', { level: 1, name: 'Accrual runs' })).toBeVisible();
      await page.getByRole('button', { name: 'Run accrual' }).click();
      await dialog(page, 'Run accrual').getByRole('button', { name: 'Run' }).click();
      await expect(page.getByText(/^Accrual done:/)).toBeVisible();
    });

    await test.step('see the balance on the leave page', async () => {
      await page.goto('/leave/admin');
      await expect(page.getByRole('heading', { level: 1, name: 'Leave' })).toBeVisible();
      const table = page.getByRole('table', { name: 'Leave balances' });
      const header = table.getByRole('columnheader', { name: typeName, exact: true });
      await expect(header).toBeVisible();
      const column = await header.evaluate((cell: HTMLTableCellElement) => cell.cellIndex + 1);
      await expect(
        table
          .locator(`tbody tr > td:nth-child(${column})`)
          .filter({ hasText: /^1\.5 days$/ })
          .first(),
      ).toBeVisible();
      await captureBoth(page, `h11-leave-setup-${process.env.GITHUB_SHA?.slice(0, 7) ?? 'local'}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
    });
  } finally {
    await founder.context.close();
  }
});
