// H23 payroll-input register browser check (E1): HR builds, waives the blockers, a second person locks, and the
// register downloads. Demo seed; re-runnable: skips to the Download check when the register is already locked.
import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('HR builds, waives, a second person locks, and the register downloads', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const hrHead = await signInAs(browser, app, 'hrhead');
    opened.push(hrHead);
    await hrHead.page.setViewportSize({ width: 1280, height: 800 });
    const hrStaff = await signInAs(browser, app, 'hrstaff');
    opened.push(hrStaff);
    await hrStaff.page.setViewportSize({ width: 1280, height: 800 });

    let periodLabel = '';
    await test.step('find the latest locked attendance period, locking one if none is locked', async () => {
      const page = hrHead.page;
      await page.goto('/attendance/periods');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      const table = page.getByRole('table', { name: 'Attendance periods' });
      await expect(table).toBeVisible();
      const lockedRows = table.getByRole('row').filter({ hasText: 'Locked' });
      if ((await lockedRows.count()) === 0) {
        const lock = table.getByRole('button', { name: 'Lock', exact: true }).first();
        await expect(lock).toBeVisible();
        await lock.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
        await expect(page.getByText('Period locked.')).toBeVisible();
      }
      await expect(table.getByRole('row').filter({ hasText: 'Locked' }).first()).toBeVisible();
      periodLabel = (
        await table
          .getByRole('row')
          .filter({ hasText: 'Locked' })
          .first()
          .locator('td')
          .first()
          .innerText()
      ).trim();
      expect(periodLabel).not.toBe('');
    });

    const page = hrStaff.page;
    await test.step('open the live register or build it', async () => {
      await page.goto('/payroll-inputs');
      await expect(page.getByRole('heading', { level: 1, name: 'Payroll' })).toBeVisible();
      const registers = page.getByRole('table', { name: 'Payroll registers' });
      const liveRow = registers
        .getByRole('row')
        .filter({ hasText: periodLabel })
        .filter({ hasText: /Draft|Locked/ })
        .first();
      if ((await liveRow.count()) > 0) {
        await liveRow.getByRole('link').first().click();
      } else {
        await page.getByRole('button', { name: 'Build', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('heading', { name: 'Build payroll inputs' })).toBeVisible();
        const period = selectByLabel(dialog, 'Attendance period');
        await chooseOption(period, { label: periodLabel });
        await dialog.getByRole('button', { name: 'Build', exact: true }).click();
      }
      await expect(page).toHaveURL(/\/payroll-inputs\/[0-9a-f-]+$/);
      await expect(
        page.getByRole('heading', { level: 1, name: /^Payroll inputs: / }),
      ).toBeVisible();
      await expect(page.getByText(/Status: (Draft|Locked)/)).toBeVisible();
    });

    const registerUrl = page.url();
    const registerId = new URL(registerUrl).pathname.split('/').filter(Boolean).pop() ?? '';
    const alreadyLocked = (await page.getByText('Status: Locked').count()) > 0;

    if (!alreadyLocked) {
      await test.step('HR waives every blocker', async () => {
        for (let remaining = 10; remaining > 0; remaining -= 1) {
          const waive = page.getByRole('button', { name: 'Waive', exact: true });
          const count = await waive.count();
          if (count === 0) break;
          await waive.first().click();
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          await dialog.getByLabel('Reason', { exact: true }).fill('E2E waiver');
          await dialog.getByRole('button', { name: 'Waive', exact: true }).click();
          await expect(dialog).toBeHidden();
          await expect
            .poll(
              async () => await page.getByRole('button', { name: 'Waive', exact: true }).count(),
            )
            .toBeLessThan(count);
        }
        await expect(page.getByRole('button', { name: 'Waive', exact: true })).toHaveCount(0);
      });

      await test.step('HR cannot lock a register they built', async () => {
        await page.getByRole('button', { name: 'Lock', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
        await expect(page.getByText('Someone else must lock this register.')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      });

      await test.step('a second HR person locks it', async () => {
        await hrHead.page.goto(registerUrl);
        const headPage = hrHead.page;
        await expect(
          headPage.getByRole('heading', { level: 1, name: /^Payroll inputs: / }),
        ).toBeVisible();
        await expect(headPage.getByText('Status: Draft')).toBeVisible();
        await headPage.getByRole('button', { name: 'Lock', exact: true }).click();
        const dialog = headPage.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
        await expect(headPage.getByText('Status: Locked')).toBeVisible();
      });
    }

    await test.step('the locked register downloads as CSV', async () => {
      const downloadPage = hrHead.page;
      if (new URL(downloadPage.url()).pathname !== new URL(registerUrl).pathname) {
        await downloadPage.goto(registerUrl);
      }
      await expect(downloadPage.getByText('Status: Locked')).toBeVisible();
      const [response] = await Promise.all([
        downloadPage.waitForResponse(
          (res) =>
            res.url().includes(`/payroll-inputs/${registerId}/export`) &&
            res.request().method() === 'GET',
        ),
        downloadPage.getByRole('button', { name: 'Download', exact: true }).click(),
      ]);
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('text/csv');
    });
  } finally {
    await Promise.all(opened.map((session) => session.context.close()));
  }
});
