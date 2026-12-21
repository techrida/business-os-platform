// Purchase request files against the real stack with the virus scanner (unit S01, `pnpm stack:up:files`): an
// emergency request is refused without emergency evidence, takes a clean PDF marked as evidence, then submits, and
// after submit the Files panel is read-only, on a desktop and on a 390 px phone width.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByName } from '../../helpers/select';

const EVIDENCE_MISSING = 'Add at least one file marked Emergency evidence before you submit.';

async function submit(page: Page) {
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  const dialog = page.getByRole('dialog', { name: 'Submit for approval?' });
  await dialog.getByRole('button', { name: 'Submit for approval' }).click();
  return dialog;
}

async function expectReadOnlyFiles(page: Page, filename: string) {
  const filesPanel = page.getByRole('region', { name: 'Files' });
  const files = filesPanel.getByRole('list', { name: 'Files of the request' });
  await expect(files.getByText(filename)).toBeVisible();
  await expect(files.getByText('Emergency evidence')).toBeVisible();
  await expect(files.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  await expect(files.getByRole('checkbox')).toHaveCount(0);
  await expect(filesPanel.getByRole('button', { name: 'Attach file' })).toHaveCount(0);
}

test('a requester attaches emergency evidence, submit is refused without it, and the file shows read-only after submit', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const filename = `evidence-${Date.now()}.pdf`;
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;

    await test.step('a new emergency draft', async () => {
      await page.goto('/procurement/requests/new');
      await page.waitForLoadState('networkidle');
      await fillDateField(page, 'Needed by', '2027-12-31');
      await chooseOption(selectByName(page, 'departmentId'), { index: 0 });
      await chooseOption(selectByName(page, 'costCenterId'), { index: 0 });
      await page.getByLabel('Budget code').fill('E2E-S01');
      await page.getByLabel('Why is this needed?').fill(`E2E emergency request ${Date.now()}`);
      await page.getByText('This is an emergency purchase').click();
      await page.getByLabel('Why is it an emergency?').fill('The pump failed');
      await page.getByLabel('Description').fill('Replacement pump');
      await page.getByLabel('Unit', { exact: true }).fill('pcs');
      await page.getByLabel('Quantity', { exact: true }).first().fill('1');
      await page
        .getByLabel(/Estimated unit price/)
        .first()
        .fill('25000.00');
      await page.getByRole('button', { name: 'Save draft' }).click();
      await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}\?created=1/);
    });

    await test.step('submit without evidence is refused', async () => {
      const dialog = await submit(page);
      await expect(dialog.getByRole('alert').getByText(EVIDENCE_MISSING)).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
    });

    await test.step('attach a PDF, wait for the scan, check its emergency evidence mark', async () => {
      await expect(page.getByText('No files yet')).toBeVisible();
      await page.getByLabel('File to attach').setInputFiles({
        name: filename,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S01 emergency evidence'),
      });
      const files = page.getByRole('list', { name: 'Files of the request' });
      await expect(files.getByText(filename)).toBeVisible({ timeout: 30_000 });
      await expect(async () => {
        await page.reload();
        await expect(files.getByText('Checks passed')).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 90_000 });
      // A file added to an emergency request comes marked as evidence; the mark can be taken off and put back.
      const evidence = files.getByRole('checkbox', { name: 'Emergency evidence' });
      await expect(evidence).toHaveAttribute('aria-checked', 'true');
      await evidence.click();
      await expect(evidence).toHaveAttribute('aria-checked', 'false');
      await evidence.click();
      await expect(evidence).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('submit succeeds and the files are read-only', async () => {
      await submit(page);
      await expect(page.getByText('Awaiting approval', { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await page.reload();
      await expect(page.getByText('Awaiting approval', { exact: true })).toBeVisible();
      await expectReadOnlyFiles(page, filename);
    });

    await test.step('the read-only panel at 390 px', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expectReadOnlyFiles(page, filename);
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
