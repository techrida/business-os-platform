import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { capture, fits, projectId } from '../../workspace/e2e/helpers/p5-project';
import { minimalPdf } from '../../workspace/e2e/helpers/pdf-fixture';

test.describe.configure({ mode: 'serial' });

const id = projectId();
const url = '/projects/' + id;
test.skip(!id || !process.env.PORTAL_E2E_BASE_URL, 'Requires the Phase 5 project fixture');
const admin = process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE;
const user = process.env.PORTAL_E2E_CUSTOMER_USER_STATE;
const foreign = process.env.PORTAL_E2E_FOREIGN_CUSTOMER_STATE;

test.describe('Customer project', () => {
  test.skip(!user || !existsSync(user), 'Requires a customer user');
  test.use({ storageState: user });
  test('the customer sees the milestone and can submit a change request', async ({ page }) => {
    await page.goto(url);
    const main = page.getByRole('main');
    await expect(
      page.getByRole('contentinfo').getByRole('link', { name: /Source code.*AGPL/ }),
    ).toBeVisible();
    await expect(main.locator('header').getByText('In progress', { exact: true })).toBeVisible();
    const hidden = /Internal delivery task|cost rate|budget|margin|cost delta|effort hours/i;
    await expect(main.getByRole('heading', { name: 'Delivery acceptance' })).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [tab, screen] of [
        ['Milestones', '05-project'],
        ['Files', '06-files'],
        ['UAT', '07-uat'],
        ['Discussion', '08-discussion'],
        ['Change requests', '09-change-request'],
      ] as const) {
        await page.getByRole('tab', { name: new RegExp('^' + tab) }).click();
        await expect(page.getByRole('tabpanel')).toBeVisible();
        await expect(main).not.toContainText(hidden);
        if (tab === 'Change requests') {
          await page.getByRole('button', { name: 'Submit change request' }).click();
          await expect(page.getByRole('dialog').getByLabel('Title')).toBeVisible();
        }
        await capture(page, screen);
        await fits(page);
        if (tab === 'Change requests') await page.getByRole('button', { name: 'Cancel' }).click();
      }
    }
    const title = 'Change delivery date ' + Date.now();
    await page.getByRole('button', { name: 'Submit change request' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Title').fill(title);
    await dialog.getByLabel('Description').fill('Move the delivery date by one day.');
    await dialog
      .getByLabel('Business justification')
      .fill('Allow the customer to attend acceptance.');
    await dialog.getByRole('button', { name: 'Submit request' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await page.getByRole('tab', { name: /^Change requests/ }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
  });
});
test.describe('Milestone acceptance', () => {
  test.skip(!admin || !existsSync(admin), 'Requires a customer administrator');
  test.use({ storageState: admin });
  test('the administrator uploads signed evidence and signs off the delivery milestone', async ({
    page,
  }) => {
    await page.goto(url);
    const milestone = page.getByRole('article').filter({ hasText: 'Delivery acceptance' });
    await milestone.getByRole('button', { name: 'Sign off' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Sign-off evidence').setInputFiles({
      name: 'delivery-acceptance.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('Signed delivery acceptance'),
    });
    await expect(dialog.getByRole('list', { name: 'Uploaded files' })).toContainText(
      'delivery-acceptance.pdf',
    );
    await dialog.getByRole('button', { name: 'Sign off milestone' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(milestone.getByText('Accepted', { exact: true })).toBeVisible();
  });
});
test.describe('Other customer', () => {
  test.skip(!foreign || !existsSync(foreign), 'Requires a second customer company');
  test.use({ storageState: foreign });
  test('the project link renders Project not found', async ({ page }) => {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Project not found' })).toBeVisible();
  });
});
