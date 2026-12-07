import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

/** The hosted QA report retains attachments even when no local evidence directory was configured. */
async function captureContract(page: Page, name: string) {
  await captureBoth(page, name);
  if (process.env.BOS_E2E_P5_EVIDENCE_DIR) return;
  const original = page.viewportSize();
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      // The shared navigation drawer animates closed when switching from desktop to phone.
      if (width === 390) await expect(page.locator('#app-sidebar')).not.toBeVisible();
      await fits(page);
      await test.info().attach(`${name}-${width}`, {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
}
test('sales creates and edits an NDA and management approves it', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const stamp = Date.now();
  const templateName = `E2E NDA ${stamp}`;
  const founder = await signInAs(browser, app, 'founder');
  let templatePath: string | undefined;
  let sales: Awaited<ReturnType<typeof signInAs>> | undefined;
  let mgmt: Awaited<ReturnType<typeof signInAs>> | undefined;
  try {
    const setup = founder.page;
    await setup.goto('/settings/documents/templates/new?documentType=contract');
    await setup.getByLabel('Name', { exact: true }).fill(templateName);
    await setup.getByLabel('Type', { exact: true }).click();
    await setup.getByRole('option', { name: 'NDA', exact: true }).click();
    const block = setup.locator('li[data-key]').first();
    await block.getByLabel('Title', { exact: true }).fill('Confidentiality');
    await block
      .getByLabel('Body', { exact: true })
      .fill("Each party keeps the other's information confidential.");
    await setup.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(setup).toHaveURL(/\/settings\/documents\/templates\/[0-9a-f-]{36}$/);
    templatePath = new URL(setup.url()).pathname;
    await setup.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(setup.getByText('Published', { exact: true }).first()).toBeVisible();

    sales = await signInAs(browser, app, 'sales');
    const page = sales.page;
    await page.goto('/contracts');
    await expect(page.getByRole('heading', { name: 'Contracts', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'New contract', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New contract' });
    await dialog.getByLabel('Type', { exact: true }).click();
    await dialog.getByRole('option', { name: 'NDA', exact: true }).click();
    await dialog.getByLabel('Customer', { exact: true }).click();
    const customer = dialog.getByRole('option').first();
    await expect(customer, 'no customer to contract with').toBeVisible();
    await customer.click();
    await dialog.getByLabel('Template', { exact: true }).click();
    await dialog.getByRole('option', { name: templateName, exact: true }).click();
    await dialog.getByLabel('Title', { exact: true }).fill(`E2E NDA contract ${stamp}`);
    await dialog.getByRole('button', { name: 'Create draft', exact: true }).click();
    await expect(page).toHaveURL(/\/contracts\/[0-9a-f-]{36}\?created=1$/);
    await expect(page.getByText('Contract created.', { exact: true })).toBeVisible();
    const contractPath = new URL(page.url()).pathname;
    const clauses = page.getByRole('region', { name: 'Clauses' });
    await clauses
      .getByLabel('Text', { exact: true })
      .first()
      .fill("Each party keeps the other's information confidential for five years.");
    await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeDisabled();
    await clauses.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText('Sent for approval.', { exact: true })).toBeVisible();
    await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible();

    mgmt = await signInAs(browser, app, 'management');
    await mgmt.page.goto(contractPath);
    const approval = mgmt.page.getByRole('region', { name: 'Approval' });
    await approval.getByRole('button', { name: 'Approve', exact: true }).click();
    await mgmt.page
      .getByRole('dialog', { name: 'Approve request' })
      .getByRole('button', { name: 'Approve', exact: true })
      .click();
    // The shared DecisionForm redirects to Inbox on a successful decision; follow the same record back.
    await expect(mgmt.page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
    await mgmt.page.goto(contractPath);
    await expect(mgmt.page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(
      mgmt.page.getByText("Each party keeps the other's information confidential for five years.", {
        exact: true,
      }),
    ).toBeVisible();
    await captureContract(mgmt.page, 'c15-contract');
    await mgmt.page.setViewportSize({ width: 390, height: 844 });
    await fits(mgmt.page);
    await page.goto('/contracts');
    await expect(
      page.getByRole('row').filter({ hasText: `E2E NDA contract ${stamp}` }),
    ).toBeVisible();
    await captureContract(page, 'c15-contract-list');
  } finally {
    try {
      if (templatePath !== undefined) {
        await founder.page.goto(templatePath);
        const retire = founder.page.getByRole('button', { name: 'Retire', exact: true });
        if (await retire.isVisible()) {
          await retire.click();
          await founder.page
            .getByRole('alertdialog', { name: 'Retire this template?' })
            .or(founder.page.getByRole('dialog', { name: 'Retire this template?' }))
            .getByRole('button', { name: 'Retire', exact: true })
            .click();
          await expect(founder.page.getByText('Retired', { exact: true }).first()).toBeVisible();
        }
      }
    } finally {
      await Promise.all([founder.context.close(), sales?.context.close(), mgmt?.context.close()]);
    }
  }
});
