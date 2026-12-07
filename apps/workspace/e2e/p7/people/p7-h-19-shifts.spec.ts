// Settings > People > Shifts against the real stack (P7 unit H19, browser check E1): the Founder creates a night shift,
// assigns it to everyone for one random day of 2089, and the page fits a 390 px phone; Sales, who cannot manage
// attendance settings, cannot open the page. The shift name and the date are random so reruns on a shared stack
// do not collide.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const randomLetters = (count: number) =>
  Array.from({ length: count }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');

test('create a shift and assign it to everyone', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const app = baseURL ?? 'https://app.localhost';
  const name = `E2E Night ${randomLetters(6)}`;
  const month = String(1 + Math.floor(Math.random() * 12)).padStart(2, '0');
  const dayOfMonth = String(1 + Math.floor(Math.random() * 28)).padStart(2, '0');
  const date = `2089-${month}-${dayOfMonth}`;
  const founder = await signInAs(browser, app, 'founder');
  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = founder;
    await page.goto('/settings/people/shifts');
    await expect(page.getByRole('heading', { level: 1, name: 'Shifts' })).toBeVisible();

    await page.getByRole('button', { name: 'Add shift' }).click();
    const shiftDialog = page.getByRole('dialog');
    await shiftDialog.getByLabel('Name', { exact: true }).fill(name);
    await shiftDialog.getByLabel('Starts at').fill('22:00');
    await shiftDialog.getByLabel('Ends at').fill('06:00');
    await shiftDialog.getByLabel('Break (minutes)').fill('30');
    await shiftDialog.getByLabel(/^Full day \(minutes\)/).fill('420');
    await shiftDialog.getByLabel('Half day (minutes)').fill('210');
    await shiftDialog.getByRole('button', { name: 'Save' }).click();
    const shifts = page.getByRole('table', { name: 'Shifts' });
    await expect(
      shifts
        .getByRole('row')
        .filter({ hasText: name })
        .filter({ hasText: '22:00–06:00 (next day)' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Assign shift' }).click();
    const assignDialog = page.getByRole('dialog');
    await chooseOption(selectByLabel(assignDialog, 'Shift'), { label: name });
    for (const day of ['Sunday', 'Monday', 'Tuesday', 'Thursday', 'Friday']) {
      await assignDialog.getByRole('checkbox', { name: day }).click();
    }
    await fillDateField(page, 'From', date);
    await fillDateField(page, 'To', date);
    await assignDialog.getByRole('button', { name: 'Save' }).click();
    const assignments = page.getByRole('table', { name: 'Shift assignments' });
    await expect(
      assignments
        .getByRole('row')
        .filter({ hasText: 'Everyone (default)' })
        .filter({ hasText: 'Wed' })
        .filter({ hasText: date }),
    ).toBeVisible();

    await captureBoth(page, 'h19-shifts-p7');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);

    await sales.page.goto('/settings/people/shifts');
    await expect(sales.page.getByRole('heading', { level: 1, name: 'Shifts' })).toHaveCount(0);
  } finally {
    await founder.context.close();
    await sales.context.close();
  }
});
