import { existsSync } from 'node:fs';
import { expect, test, type BrowserContext } from '@playwright/test';
import { signInAs } from './helpers/memo-flow';
import { projectId, captureBoth, fits } from './helpers/p5-project';
import { minimalPdf } from './helpers/pdf-fixture';
import { approveInboxRequest, pickFromCombobox } from './helpers/fixture-flow';
import { chooseOption, selectByLabel } from './helpers/select';

test.describe.configure({ mode: 'serial' });

test('UAT rejects stale and unsigned decisions, then a management waiver clears the closure gate', async ({
  browser,
  baseURL,
}) => {
  const id = projectId();
  const states = [
    process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE,
    process.env.PORTAL_E2E_CUSTOMER_USER_STATE,
  ];
  const portal = process.env.PORTAL_E2E_BASE_URL;
  test.skip(
    !id ||
      states.some((s) => !s || !existsSync(s)) ||
      !portal ||
      !process.env.BASE_URL ||
      !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires an active Phase 5 project with the final billing line available',
  );
  test.setTimeout(300_000);
  const url = '/projects/' + id;
  const pm = await signInAs(browser, baseURL!, 'founder');
  const contexts: BrowserContext[] = [pm.context];
  const page = pm.page;
  const dialog = page.getByRole('dialog');
  const runId = Date.now();
  const title = `Final acceptance ${runId}`;
  async function customer(state: string) {
    const context = await browser.newContext({ storageState: state, baseURL: portal! });
    contexts.push(context);
    const customer = await context.newPage();
    await customer.goto(url);
    await customer.getByRole('tab', { name: /^UAT/ }).click();
    return customer;
  }
  try {
    await page.goto(url + '/milestones');
    await page.getByRole('button', { name: /New milestone/i }).click();
    await dialog.getByLabel('Title', { exact: true }).fill(title);
    await dialog.getByRole('checkbox', { name: 'Customer visible' }).check();
    await chooseOption(selectByLabel(dialog, /Billing schedule line/), {
      label: /Schedule line #3/,
    });
    await dialog.getByRole('button', { name: 'Create milestone' }).click();
    await expect(dialog).toBeHidden();
    await page.goto(url);
    await page.getByRole('button', { name: 'Move to UAT' }).click();
    await dialog.getByRole('button', { name: 'Move to UAT' }).click();
    await expect(dialog).toBeHidden();
    await page.goto(url + '/uat');
    await page.getByRole('button', { name: 'Create UAT package' }).first().click();
    await dialog.getByLabel('Package title').fill(title);
    await pickFromCombobox(page, 'Milestone', title, title);
    await dialog.getByLabel('Test case 1 title').fill('Check customer report');
    const packageFile = `customer-test-plan-${runId}.pdf`;
    const attachments = dialog.getByRole('region', { name: 'Documents' });
    await attachments.locator('input[type=file]').setInputFiles({
      name: packageFile,
      mimeType: 'application/pdf',
      buffer: minimalPdf('Customer acceptance test plan'),
    });
    const uploaded = attachments.getByRole('listitem').filter({ hasText: packageFile });
    await expect(uploaded).toContainText('Checks passed', { timeout: 30_000 });
    await captureBoth(page, '21-uat-package-attached');
    await dialog.getByRole('button', { name: 'Create draft' }).click();
    await page.getByRole('button', { name: 'Send to customer' }).click();
    await dialog.getByRole('button', { name: 'Send to customer' }).click();
    await expect(dialog).toBeHidden();

    const admin = await customer(states[0]!);
    const reviewer = await customer(states[1]!);
    await admin.setViewportSize({ width: 390, height: 844 });
    const record = admin.getByRole('button', { name: 'Record UAT decision' });
    await expect(admin.getByRole('tabpanel')).toContainText(title);
    await expect(admin.getByRole('main')).not.toContainText(
      /Internal delivery task|cost rate|budget|margin|cost delta|effort hours/i,
    );
    await record.scrollIntoViewIfNeeded();
    await expect(record).toBeInViewport();
    await fits(admin);
    await captureBoth(admin, '20-uat-package');
    const packageRow = admin
      .getByRole('tabpanel')
      .getByRole('listitem')
      .filter({ hasText: packageFile });
    await expect(packageRow.getByText(packageFile, { exact: true })).toBeVisible();
    await expect(packageRow.getByRole('button', { name: 'Preview' })).toBeVisible();
    await expect(packageRow.getByText('Not scanned', { exact: true })).toHaveCount(0);
    await captureBoth(admin, '22-uat-package-files');
    await packageRow.getByRole('button', { name: 'Preview' }).click();
    const preview = admin.getByRole('dialog', { name: packageFile });
    await expect(preview.getByRole('heading', { name: packageFile })).toBeVisible();
    await expect(
      preview.getByRole('document', { name: 'Preview of ' + packageFile }),
    ).toHaveAttribute('aria-busy', 'false');
    await captureBoth(admin, '23-uat-package-preview');
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(preview).toBeHidden();
    const decision = admin.getByRole('dialog');
    await admin.getByRole('button', { name: 'Record UAT decision' }).click();
    await reviewer.getByRole('button', { name: 'Add observation' }).click();
    const observation = reviewer.getByRole('dialog');
    await chooseOption(selectByLabel(observation, 'Severity'), 'critical');
    await observation.getByLabel('Description').fill('Monthly report needs reconciliation');
    await observation.getByRole('button', { name: 'Save observation' }).click();
    await expect(observation).toBeHidden();
    const save = decision.getByRole('button', { name: 'Save decision' });
    const response = () =>
      admin.waitForResponse(
        (r) => r.url().endsWith('/sign-off') && r.request().method() === 'POST',
      );
    const stale = response();
    await save.click();
    expect((await stale).status()).toBe(409);
    await expect(decision.getByRole('alert')).toBeVisible();
    await admin.reload();
    await admin.getByRole('tab', { name: /^UAT/ }).click();
    await admin.getByRole('button', { name: 'Record UAT decision' }).click();
    await chooseOption(selectByLabel(decision, 'Decision'), 'accept_with_observations');
    const unsigned = response();
    await save.click();
    expect((await unsigned).status()).toBe(422);
    await expect(decision.getByRole('alert')).toContainText(/evidence|signed/i);
    await captureBoth(admin, '12-uat-billing-refusal');
    await decision.getByLabel(/UAT sign-off document/).setInputFiles({
      name: 'signed-uat.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('Signed acceptance with observations'),
    });
    await expect(decision.getByRole('list', { name: 'Uploaded files' })).toContainText(
      'signed-uat.pdf',
    );
    await save.click();
    await expect(decision).toBeHidden();
    await expect(admin.getByText('With notes', { exact: true })).toBeVisible();
    await page.goto(url + '/closure');
    const complete = page.getByRole('button', { name: 'Complete Project' });
    for (const label of [
      'Deliverables accepted',
      'Billing reconciled',
      'Support handover completed',
      'Profitability reviewed',
    ]) {
      const row = page
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: label }) });
      await row.getByRole('button', { name: 'Mark done: ' + label }).click();
      await dialog.getByRole('button', { name: 'Mark done' }).click();
      await expect(row.getByText('Done', { exact: true })).toBeVisible();
    }
    const uatRow = page.getByRole('row').filter({ hasText: 'UAT signed off' });
    await expect(uatRow.getByText('Open', { exact: true })).toBeVisible();
    await expect(complete).toBeDisabled();
    await captureBoth(page, '13-closure-blocked');
    await page.goto(url + '/uat');
    await page.getByRole('button', { name: 'Request Management waiver' }).click();
    await dialog.getByRole('checkbox', { name: 'Monthly report needs reconciliation' }).check();
    await dialog.getByLabel('Reason').fill('Customer accepted the documented workaround');
    await dialog.getByRole('button', { name: 'Request waiver' }).click();
    await expect(dialog).toBeHidden();
    const management = await signInAs(browser, baseURL!, 'management');
    contexts.push(management.context);
    await approveInboxRequest(management.page, title, 'Workaround accepted');
    await page.goto(url + '/closure');
    await expect(uatRow.getByText('Waived', { exact: true })).toBeVisible();
    await expect(complete).toBeEnabled();
    await complete.click();
    await dialog.getByRole('button', { name: 'Complete Project' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
    await captureBoth(page, '14-project-completed');
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});
