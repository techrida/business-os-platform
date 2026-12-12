// Settings > People > Attendance and Attendance > Imports against the real stack (P7 unit H17, browser check E1):
// HR registers a uniquely named device, drops a two-good-line, one-garbage-line ZKTeco file into the native chooser
// (which creates the preview once, with no separate Upload click), commits it, reads the error queue, then maps the
// unknown device user to the seeded employee Anita Break. The serial and the device user id are random, so reruns
// on a shared stack do not collide; the punches stay in the append-only raw log by design.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const HINT = 'Up to 2 MB. Upload creates a preview. Commit adds the attendance records.';
const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

/** One count of the preview's Counts group ("New", "Duplicate", "Invalid"), as the paragraph holding its label. */
function count(page: Page, label: 'New' | 'Duplicate' | 'Invalid') {
  return page
    .getByRole('group', { name: 'Counts' })
    .locator('p')
    .filter({ has: page.getByText(label, { exact: true }) });
}

test('import a device file, commit it and map the unknown device user', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const serial = `E2E-${Date.now()}`;
  const deviceName = `E2E device ${serial}`;
  const uid = `9${String(Math.floor(10000 + Math.random() * 90000))}`;
  const file = Buffer.from(
    [
      `${uid}\t2026-12-01 09:00:00\t1\t0`,
      `${uid}\t2026-12-01 18:00:00\t1\t1`,
      'garbage',
    ].join('\n'),
  );
  const hr = await signInAs(browser, app, 'hrhead');
  try {
    const { page } = hr;

    await test.step('HR adds a uniquely named attendance device', async () => {
      await page.goto('/settings/people/attendance');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      await page.getByRole('button', { name: 'Add device' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add device' });
      await dialog.getByLabel('Name', { exact: true }).fill(deviceName);
      await dialog.getByLabel('Serial number', { exact: true }).fill(serial);
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole('table', { name: 'Devices' }).getByRole('row').filter({ hasText: serial }),
      ).toBeVisible();
    });

    await test.step('the native chooser creates the preview once', async () => {
      await page.goto('/attendance/imports');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      await expect(page.getByText(HINT, { exact: true })).toBeVisible();
      const deviceSelect = selectByLabel(page, 'Device');
      await chooseOption(deviceSelect, { label: deviceName });
      await expect(deviceSelect).toContainText(serial);
      const formatSelect = selectByLabel(page, 'File format');
      await chooseOption(formatSelect, { label: 'ZKTeco attendance log (.dat)' });
      await expect(formatSelect).toContainText('ZKTeco attendance log (.dat)');
      // No Upload click: choosing the file starts the one automatic submit (UIP-FORM-001); with JavaScript
      // off only the <noscript> button posts the same multipart form.
      await page.locator('input[type="file"][name="file"]').setInputFiles({
        name: 'attlog.dat',
        mimeType: 'application/octet-stream',
        buffer: file,
      });
      await page.waitForURL(/\/attendance\/imports\/[0-9a-f-]{36}$/, { timeout: 30_000 });
      await expect(
        page.getByRole('heading', { level: 1, name: 'Import attlog.dat' }),
      ).toBeVisible();
      // The upload created a preview only; nothing was committed yet.
      await expect(page.getByRole('table', { name: 'Error queue' })).toHaveCount(0);
      await expect(count(page, 'New')).toHaveText(/^New\s*2$/);
      await expect(count(page, 'Duplicate')).toHaveText(/^Duplicate\s*0$/);
      await expect(count(page, 'Invalid')).toHaveText(/^Invalid\s*1$/);
      await expect(
        page.getByRole('table', { name: 'Preview' }).getByRole('row').filter({ hasText: uid }),
      ).toHaveCount(2);
    });

    await test.step('HR commits the preview and reads the error queue', async () => {
      await page.getByRole('button', { name: 'Commit' }).click();
      await expect(page.getByText(/^Committed on /)).toBeVisible({ timeout: 30_000 });
      const queue = page.getByRole('table', { name: 'Error queue' });
      const badLine = queue.getByRole('row').filter({ hasText: 'garbage' });
      await expect(badLine).toHaveCount(1);
      await expect(badLine).toContainText('Bad format');

      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await captureBoth(page, `h17-attendance-import-${shortSha}`);
    });

    await test.step('HR maps the unknown device user to Anita Break', async () => {
      await page.goto('/settings/people/attendance');
      await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
      const unmapped = page.getByRole('table', { name: 'Unmapped device users' });
      const unmappedRow = unmapped
        .getByRole('row')
        .filter({ hasText: uid })
        .filter({ hasText: deviceName });
      await expect(unmappedRow).toHaveCount(1);
      // Device, Device user, Punches: the two committed punches.
      await expect(unmappedRow.getByRole('cell').nth(2)).toHaveText('2');

      await page.getByRole('button', { name: `Map ${uid} on ${deviceName}` }).click();
      const dialog = page.getByRole('dialog', { name: 'Map device user' });
      await dialog.getByRole('combobox', { name: 'Employee', exact: true }).fill('Anita Break');
      await page
        .getByRole('option')
        .filter({ hasText: 'Anita Break' })
        .first()
        .click();
      await fillDateField(page, 'From', '2026-12-01');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();

      await expect(
        unmapped.getByRole('row').filter({ hasText: uid }).filter({ hasText: deviceName }),
      ).toHaveCount(0);
      const mappedRow = page
        .getByRole('table', { name: 'Device users' })
        .getByRole('row')
        .filter({ hasText: uid })
        .filter({ hasText: deviceName });
      await expect(mappedRow).toHaveCount(1);
      await expect(mappedRow).toContainText(deviceName);
      await expect(mappedRow).toContainText('Anita Break');

      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await captureBoth(page, `h17-attendance-import-settings-${shortSha}`);
    });
  } finally {
    await hr.context.close();
  }
});
