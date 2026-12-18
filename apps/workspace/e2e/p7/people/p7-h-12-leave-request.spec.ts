import { bsYearRange, fiscalYearOf, kathmanduDateString } from '@bos/locale';
import { expect, test } from '@playwright/test';
import { fillDateField } from '../../helpers/date-fields';
import { pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { selectByLabel, chooseOption } from '../../helpers/select';
import type { Page } from '@playwright/test';

function mondayInCurrentFiscalYear(): string {
  const now = new Date();
  const today = kathmanduDateString(now);
  const { start: fyStart, end: fyEnd } = bsYearRange(fiscalYearOf(now));
  const minDay = addDays(today, 14);
  const maxDay = addDays(fyEnd, -7);
  const rangeStart = minDay <= maxDay ? minDay : addDays(fyStart, 7);
  const startMs = Date.parse(`${rangeStart}T00:00:00Z`);
  const endMs = Date.parse(`${maxDay}T00:00:00Z`);
  const spanDays = Math.max(0, Math.floor((endMs - startMs) / 86_400_000));
  const offset = spanDays >= 7 ? Date.now() % (spanDays - 6) : 0;
  const date = new Date(startMs);
  date.setUTCDate(date.getUTCDate() + offset);
  while (date.getUTCDay() !== 1) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function addDays(day: string, n: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

async function ensureRequestableLeaveType(page: Page): Promise<string> {
  await page.goto('/settings/people/leave-types');
  await expect(page.getByRole('heading', { level: 1, name: 'Leave types' })).toBeVisible();
  if (await page.getByText('No leave year yet').isVisible()) {
    await page.getByRole('button', { name: 'Open leave year' }).click();
    const openYear = page.getByRole('dialog', { name: 'Open leave year' });
    await openYear.getByRole('button', { name: 'Save' }).click();
    await expect(openYear).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Leave years' })).toBeVisible();
  }

  const types = page.getByRole('table', { name: 'Leave types' });
  await expect(types).toBeVisible();
  const rows = await types.getByRole('row').all();
  for (const row of rows) {
    if ((await row.getByRole('cell', { name: 'Active', exact: true }).count()) > 0) {
      return (await row.getByRole('link').first().innerText()).trim();
    }
  }

  const annual = types.getByRole('link', { name: 'Annual leave', exact: true });
  if ((await annual.count()) > 0) {
    await annual.click();
  } else {
    const suffix = Date.now().toString();
    const name = `E2E annual leave ${suffix}`;
    await page.getByRole('button', { name: 'Add leave type' }).click();
    const add = page.getByRole('dialog', { name: 'Add leave type' });
    await add.getByLabel('Key', { exact: true }).fill(`h12_${suffix}`);
    await add.getByLabel('Name', { exact: true }).fill(name);
    await add.getByRole('button', { name: 'Save' }).click();
    await expect(add).toHaveCount(0);
    await page.getByRole('link', { name, exact: true }).click();
  }

  const ruleTable = page.getByRole('table', { name: 'Rules' });
  if ((await ruleTable.count()) === 0 || (await ruleTable.getByRole('row').count()) === 1) {
    await page.getByRole('button', { name: 'Add rule' }).click();
    const rule = page.getByRole('dialog', { name: 'Add rule' });
    await fillDateField(page, 'From', '2000-01-01');
    await chooseOption(selectByLabel(rule, 'How days are earned'), { label: 'Each BS month' });
    await rule.getByLabel('Days earned', { exact: true }).fill('1.5');
    await rule.getByRole('button', { name: 'Save' }).click();
    await expect(rule).toHaveCount(0);
  }

  const unconfirmed = ruleTable
    .getByRole('row')
    .filter({ has: page.getByText('Not confirmed', { exact: true }) });
  if ((await unconfirmed.count()) > 0) {
    await unconfirmed.first().getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(ruleTable.getByRole('cell', { name: 'Confirmed', exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  return (await page.getByRole('heading', { level: 1 }).innerText()).trim();
}

test('an employee requests leave and the manager and HR approve', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const start = mondayInCurrentFiscalYear();
  const end = addDays(start, 1);
  const hr = await signInAs(browser, app, 'hrhead');
  const employee = await signInAs(browser, app, 'employee');
  const manager = await signInAs(browser, app, 'linemanager');
  try {
    const leaveType = await ensureRequestableLeaveType(hr.page);
    await hr.page.goto('/leave/admin');
    const adjustButton = hr.page.getByRole('button', { name: 'Adjust balance' });
    await expect(adjustButton).toBeVisible();
    await adjustButton.click();
    const dialog = hr.page.getByRole('dialog', { name: 'Adjust balance' });
    await expect(dialog).toBeVisible();
    await pickFromCombobox(hr.page, 'Employee', 'Anita', 'Anita Break');
    await chooseOption(selectByLabel(dialog, 'Leave type'), { label: leaveType });
    await chooseOption(selectByLabel(dialog, 'Kind'), { label: 'Opening balance' });
    await dialog.getByLabel('Days', { exact: true }).fill('12');
    await dialog.getByLabel('Reason', { exact: true }).fill('H12 acceptance balance');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();

    await employee.page.goto('/leave/new');
    await chooseOption(selectByLabel(employee.page, 'Leave type'), { label: leaveType });
    await fillDateField(employee.page, 'From', start);
    await fillDateField(employee.page, 'To', end);
    await expect(employee.page.getByText('2 working days')).toBeVisible();
    await employee.page.getByRole('button', { name: 'Submit' }).click();
    await expect(employee.page.getByText('Waiting for manager')).toBeVisible();
    const headingText = await employee.page.getByRole('heading', { level: 1 }).textContent();
    const number = /LVR-[\w/-]+/.exec(headingText ?? '')?.[0] ?? headingText?.trim() ?? '';
    expect(number).toBeTruthy();

    await manager.page.goto(`/inbox?q=${encodeURIComponent(number)}`);
    await manager.page.getByRole('link', { name: number, exact: false }).first().click();
    await manager.page.getByRole('button', { name: 'Approve' }).click();
    await manager.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(manager.page).toHaveURL(/\/inbox(\?|$)/);
    await fits(manager.page);

    await hr.page.goto(`/inbox?q=${encodeURIComponent(number)}`);
    await hr.page.getByRole('link', { name: number, exact: false }).first().click();
    await hr.page.getByRole('button', { name: 'Approve' }).click();
    await hr.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(hr.page).toHaveURL(/\/inbox(\?|$)/);

    await employee.page.reload();
    await expect(employee.page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await employee.page.goto('/leave');
    await expect(employee.page.getByText(leaveType, { exact: true }).first()).toBeVisible();
    await captureBoth(
      employee.page,
      `h12-leave-request-${process.env.GITHUB_SHA?.slice(0, 7) ?? 'local'}`,
    );
    await manager.page.setViewportSize({ width: 390, height: 844 });
    await captureBoth(
      manager.page,
      `h12-leave-manager-${process.env.GITHUB_SHA?.slice(0, 7) ?? 'local'}`,
    );
  } finally {
    await Promise.all([hr.context.close(), employee.context.close(), manager.context.close()]);
  }
});
