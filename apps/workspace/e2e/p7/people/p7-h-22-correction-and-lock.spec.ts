// Attendance correction and period lock against the real stack (P7 unit H22, browser check E1): the demo employee
// corrects a missed punch on a phone, the line manager and HR approve it in the inbox, and HR locks a far-past BS
// month on the periods screen.
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { persona } from '../../helpers/personas';
import { chooseOption, selectByLabel } from '../../helpers/select';

const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

function kathmanduDayBefore(days: number): string {
  const today = kathmanduDateString(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

test('an employee corrects a missed punch; the manager and HR approve; HR locks a month', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const day = kathmanduDayBefore(2 + (Date.now() % 20));
  const opened: Signed[] = [];
  try {
    const hr = await signInAs(browser, app, 'hrhead');
    opened.push(hr);
    await hr.page.setViewportSize({ width: 1280, height: 800 });
    const emp = await signInAs(browser, app, 'employee');
    opened.push(emp);
    await emp.page.setViewportSize({ width: 390, height: 844 });
    const mgr = await signInAs(browser, app, 'linemanager');
    opened.push(mgr);
    await mgr.page.setViewportSize({ width: 390, height: 844 });

    let number = '';
    await test.step('the employee requests a correction', async () => {
      const page = emp.page;
      await page.goto(`/attendance/corrections/new?date=${day}`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Request correction' }),
      ).toBeVisible();
      await chooseOption(selectByLabel(page, 'Kind'), { label: 'Missed punch' });
      await fillDateField(page, 'Check-in time', day, '09:15');
      await page.getByLabel('Reason', { exact: true }).fill('E2E forgot to punch in');
      await page.getByRole('button', { name: 'Submit' }).click();
      await expect(page.getByText('Waiting for manager')).toBeVisible();
      const heading = page.getByRole('heading', { level: 1, name: /^Correction ATC-/ });
      await expect(heading).toBeVisible();
      const headingText = await heading.textContent();
      number = /ATC-[\w/-]+/.exec(headingText ?? '')?.[0] ?? '';
      expect(number).toBeTruthy();
    });

    await test.step('the line manager approves', async () => {
      const page = mgr.page;
      await page.goto(`/inbox?q=${encodeURIComponent(number)}`);
      await page.getByRole('link', { name: number, exact: false }).first().click();
      await page.getByRole('button', { name: 'Approve' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
      await expect(page).toHaveURL(/\/inbox(\?|$)/);
      await fits(page);
    });

    await test.step('HR approves', async () => {
      const page = hr.page;
      await page.goto(`/inbox?q=${encodeURIComponent(number)}`);
      await page.getByRole('link', { name: number, exact: false }).first().click();
      await page.getByRole('button', { name: 'Approve' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
      await expect(page).toHaveURL(/\/inbox(\?|$)/);
    });

    await test.step('the employee sees the correction approved', async () => {
      const page = emp.page;
      await page.reload();
      await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
      await captureBoth(page, `h22-correction-${shortSha}`);
    });

    await test.step('HR locks a month', async () => {
      const page = hr.page;
      const table = page.getByRole('table', { name: 'Attendance periods' });
      const currentBsYear = bsMonthOfDay(kathmanduDateString(new Date())).bsYear;
      await page.goto(`/attendance/periods?bsYear=${currentBsYear - 1}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      await expect(table).toBeVisible();

      const lockedRows = table
        .locator('tbody')
        .getByRole('row')
        .filter({ has: page.getByText('Locked', { exact: true }) });
      if ((await lockedRows.count()) === 0) {
        const lock = table.getByRole('button', { name: 'Lock', exact: true }).first();
        await expect(lock).toBeVisible();
        const row = lock.locator('xpath=ancestor::tr');
        const label = (await row.locator('td').first().innerText()).trim();
        await lock.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
        await expect(page.getByText('Period locked.')).toBeVisible();
        const lockedRow = table.locator('tbody').getByRole('row').filter({ hasText: label });
        await expect(lockedRow.getByText('Locked', { exact: true })).toBeVisible();
        await expect(lockedRow).toContainText(persona('hrhead').label);
      }
      await expect(
        table
          .locator('tbody')
          .getByRole('row')
          .filter({ has: page.getByText('Locked', { exact: true }) })
          .first(),
      ).toBeVisible();
      await captureBoth(page, `h22-correction-${shortSha}`);
    });
  } finally {
    await Promise.all(opened.map((session) => session.context.close()));
  }
});
