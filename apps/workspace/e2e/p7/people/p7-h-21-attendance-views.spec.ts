// Attendance views for an employee, a line manager and HR (P7 unit H21, browser check E1).
import { bsMonthOfDay, bsMonthRange, kathmanduDateString } from '@bos/locale';
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { selectByLabel } from '../../helpers/select';

const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

function kathmanduDaysBefore(days: number): string {
  const day = kathmanduDateString(new Date());
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/** Keeps the recalculation start inside the current open BS month so a locked previous month cannot block it. */
function openRecalcStart(today: string): string {
  const twoDaysAgo = kathmanduDaysBefore(2);
  const { bsYear, bsMonth } = bsMonthOfDay(today);
  const { start } = bsMonthRange(bsYear, bsMonth);
  return twoDaysAgo > start ? twoDaysAgo : start;
}

test('an employee, a manager and HR each see their attendance view', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const app = baseURL ?? 'https://app.localhost';
  const today = kathmanduDateString(new Date());
  const opened: Signed[] = [];
  try {
    const emp = await signInAs(browser, app, 'employee');
    opened.push(emp);
    await emp.page.setViewportSize({ width: 390, height: 844 });
    await test.step('the employee sees their own attendance', async () => {
      const page = emp.page;
      await page.goto('/attendance');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'My attendance' })).toBeVisible();
      const tabs = page.getByRole('navigation', { name: 'Attendance' });
      await expect(tabs.getByRole('link', { name: 'Mine', exact: true })).toBeVisible();
      await expect(tabs.getByRole('link', { name: 'Team', exact: true })).toHaveCount(0);
      await expect(tabs.getByRole('link', { name: 'All', exact: true })).toHaveCount(0);
      await fits(page);
      await captureBoth(page, `h21-views-employee-${shortSha}`);
    });

    const mgr = await signInAs(browser, app, 'linemanager');
    opened.push(mgr);
    await mgr.page.setViewportSize({ width: 390, height: 844 });
    await test.step('the manager sees one day for their team without private details', async () => {
      const page = mgr.page;
      await page.goto('/attendance/team');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      const tabs = page.getByRole('navigation', { name: 'Attendance' });
      await expect(tabs.getByRole('link', { name: 'Team', exact: true })).toBeVisible();
      await expect(tabs.getByRole('link', { name: 'All', exact: true })).toHaveCount(0);

      const table = page.getByRole('table', { name: `Team attendance on ${today}` });
      if (await table.count()) {
        for (const heading of ['Employee', 'Status', 'In', 'Out', 'Late (min)', 'Early (min)']) {
          await expect(
            table.getByRole('columnheader', { name: heading, exact: true }),
          ).toBeVisible();
        }
      } else {
        await expect(page.getByText('No attendance recorded yet', { exact: true })).toBeVisible();
      }
      await expect(page.getByText(/Location|Photo|latitude/)).toHaveCount(0);
      await fits(page);
      await captureBoth(page, `h21-views-manager-${shortSha}`);
    });

    const hr = await signInAs(browser, app, 'hrhead');
    opened.push(hr);
    await hr.page.setViewportSize({ width: 1280, height: 800 });
    await test.step('HR queues a recalculation and opens the exception report', async () => {
      const page = hr.page;
      await page.goto('/attendance/admin');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      const tabs = page.getByRole('navigation', { name: 'Attendance' });
      await expect(tabs.getByRole('link', { name: 'All', exact: true })).toBeVisible();
      const adminLinks = page.getByRole('navigation', { name: 'Attendance admin' });
      await expect(adminLinks.getByRole('link', { name: 'Register', exact: true })).toBeVisible();
      await expect(adminLinks.getByRole('link', { name: 'Exceptions', exact: true })).toBeVisible();

      await page.getByRole('button', { name: 'Recalculate', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await fillDateField(page, 'From', openRecalcStart(today));
      await fillDateField(page, 'To', today);
      await dialog.getByRole('button', { name: 'Recalculate', exact: true }).click();
      await expect(page.getByText(/^Recalculation queued for/)).toBeVisible();

      await adminLinks.getByRole('link', { name: 'Exceptions', exact: true }).click();
      await expect(page).toHaveURL(/\/attendance\/exceptions(?:\?|$)/);
      const kind = selectByLabel(page, 'Kind');
      await kind.click();
      await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
        'All kinds',
        'Missing check-out',
        'Late beyond grace',
        'Absent without leave',
        'Unmapped punches',
        'Punches after lock',
        'Photo missing',
      ]);
      await page.keyboard.press('Escape');

      const exceptions = page.getByRole('region', { name: /^Exceptions, / });
      await expect(exceptions).toBeVisible();
      const table = exceptions.getByRole('table', { name: 'Attendance exceptions' });
      if (await table.count()) {
        await expect(table).toBeVisible();
      } else {
        await expect(
          exceptions.getByText('No exceptions this month', { exact: true }),
        ).toBeVisible();
      }
      await captureBoth(page, `h21-views-hr-${shortSha}`);
    });
  } finally {
    await Promise.all(opened.map((session) => session.context.close()));
  }
});
