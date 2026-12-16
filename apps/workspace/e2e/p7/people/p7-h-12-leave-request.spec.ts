import { expect, test } from '@playwright/test';
import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { selectByLabel, chooseOption } from '../../helpers/select';

function mondayAtLeastDays(days: number): string {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  while (date.getUTCDay() !== 1) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function addDays(day: string, n: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

test('an employee requests leave and the manager and HR approve', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const start = mondayAtLeastDays(60 + (Date.now() % 200));
  const end = addDays(start, 1);
  const hr = await signInAs(browser, app, 'hrhead');
  const employee = await signInAs(browser, app, 'employee');
  const manager = await signInAs(browser, app, 'linemanager');
  try {
    await hr.page.goto('/settings/people/leave-types');
    if (
      await hr.page
        .getByText('No leave year yet')
        .isVisible()
        .catch(() => false)
    ) {
      await hr.page.getByRole('button', { name: 'Open leave year' }).click();
      await hr.page
        .getByRole('dialog', { name: 'Open leave year' })
        .getByRole('button', { name: 'Save' })
        .click();
    }
    await hr.page.goto('/leave/admin');
    const opening = await hr.page.getByRole('button', { name: 'Adjust balance' }).count();
    if (opening) {
      await hr.page.getByRole('button', { name: 'Adjust balance' }).click();
      const dialog = hr.page.getByRole('dialog', { name: 'Adjust balance' });
      await chooseOption(selectByLabel(dialog, 'Employee'), { label: 'Anita Break' });
      await chooseOption(selectByLabel(dialog, 'Leave type'), { label: 'Annual leave' });
      await chooseOption(selectByLabel(dialog, 'Kind'), { label: 'Opening balance' });
      await dialog.getByLabel('Days', { exact: true }).fill('12');
      await dialog.getByLabel('Reason', { exact: true }).fill('H12 acceptance balance');
      await dialog.getByRole('button', { name: 'Save' }).click();
    }

    await employee.page.goto('/leave/new');
    await chooseOption(selectByLabel(employee.page, 'Leave type'), { label: 'Annual leave' });
    await fillDateField(employee.page, 'From', start);
    await fillDateField(employee.page, 'To', end);
    await expect(employee.page.getByText('2 working days')).toBeVisible();
    await employee.page.getByRole('button', { name: 'Submit' }).click();
    await expect(employee.page.getByText('Waiting for manager')).toBeVisible();
    const number = await employee.page.getByRole('heading', { level: 1 }).textContent();

    await manager.page.goto('/inbox');
    await manager.page
      .getByText(number ?? '', { exact: false })
      .first()
      .click();
    await manager.page.getByRole('button', { name: 'Approve' }).click();
    await manager.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await fits(manager.page);

    await hr.page.goto('/inbox');
    await hr.page
      .getByText(number ?? '', { exact: false })
      .first()
      .click();
    await hr.page.getByRole('button', { name: 'Approve' }).click();
    await hr.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();

    await employee.page.reload();
    await expect(employee.page.getByText('Approved')).toBeVisible();
    await employee.page.goto('/leave');
    await expect(employee.page.getByText('Annual leave')).toBeVisible();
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
