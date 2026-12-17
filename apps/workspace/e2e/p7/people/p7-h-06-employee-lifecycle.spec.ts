import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { fillDateField } from '../../helpers/date-fields';
import { pickFromCombobox } from '../../helpers/fixture-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';

const date = (days = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const suffix = Date.now().toString();

test('HR adds an employee, assigns a manager and records an exit', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'hrhead');
  try {
    await page.goto('/people');
    await expect(page.getByRole('heading', { level: 1, name: 'Employees' })).toBeVisible();
    await page.getByRole('link', { name: 'Add employee' }).click();
    await page.getByLabel('Employee number').fill(`E2E-${suffix}`);
    await page.getByLabel('Legal name').fill(`Paige Turner ${suffix}`);
    await chooseOption(selectByLabel(page, 'Employment type'), 'permanent');
    await fillDateField(page, 'Join date', date());
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/people\/[0-9a-f-]+\?created=1/i);
    await expect(page.getByText('Onboarding', { exact: true })).toBeVisible();
    await expect(page.getByText('No login', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByText('Active', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Assign manager' }).click();
    const managerDialog = page.getByRole('dialog', { name: 'Assign manager' });
    await expect(managerDialog).toBeVisible();
    await pickFromCombobox(page, 'Manager', 'Manny Jer', 'Manny Jer');
    await fillDateField(page, 'From', date());
    await managerDialog.getByRole('button', { name: 'Save' }).click();
    await expect(managerDialog).toBeHidden();
    await expect(page.getByText('Manager assigned.')).toBeVisible();
    await expect(page.getByText('Manny Jer', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Record exit' }).click();
    const exitDialog = page.getByRole('dialog', { name: 'Record exit' });
    await expect(exitDialog).toBeVisible();
    await fillDateField(page, 'Exit date', date(30));
    await exitDialog.getByLabel('Reason').fill('Moving abroad');
    await exitDialog.getByRole('button', { name: 'Save' }).click();
    await expect(exitDialog).toBeHidden();
    await expect(page.getByText(/^Leaving on /)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath('h06-employee-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('h06-employee-1280.png'), fullPage: true });
    await page.goto('/people');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath('h06-directory-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('h06-directory-1280.png'), fullPage: true });
  } finally {
    await context.close();
  }
});
