import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { projectId, capture } from '../../workspace/e2e/helpers/p5-project';
import { minimalPdf } from '../../workspace/e2e/helpers/pdf-fixture';

test.describe.configure({ mode: 'serial' });

const state = process.env.PORTAL_E2E_CUSTOMER_USER_STATE;
test.use({ storageState: state });
test('an upload with scanning disabled explicitly says Not scanned', async ({ page }) => {
  const id = projectId();
  test.skip(
    !id ||
      !state ||
      !existsSync(state) ||
      !process.env.PORTAL_E2E_BASE_URL ||
      process.env.BOS_E2E_P5_SCAN_OFF !== '1',
    'Requires the Phase 5 upload stack with scanning disabled',
  );
  await page.goto('/projects/' + id);
  await page.getByRole('tab', { name: /^Change requests/ }).click();
  await page.getByRole('button', { name: 'Submit change request' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Supporting files/).setInputFiles({
    name: 'change.pdf',
    mimeType: 'application/pdf',
    buffer: minimalPdf('Change evidence'),
  });
  const files = dialog.getByRole('list', { name: 'Uploaded files' });
  await expect(files.getByText('Not scanned', { exact: true })).toBeVisible();
  await expect(files.getByText(/^(scanned|clean|ready)$/i)).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await capture(page, '10-unscanned-evidence');
  }
});
