import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signInAs, type Signed } from './helpers/memo-flow';
import { projectId, captureBoth } from './helpers/p5-project';
import { minimalPdf } from './helpers/pdf-fixture';
import { approveInboxRequest } from './helpers/fixture-flow';
import { chooseOption, selectByLabel } from './helpers/select';

test.describe.configure({ mode: 'serial' });

test('a priced customer change requires signed evidence, internal and customer approval before Apply', async ({
  browser,
  baseURL,
}) => {
  const id = projectId();
  const state = process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE;
  const portal = process.env.PORTAL_E2E_BASE_URL;
  test.skip(
    !id ||
      !state ||
      !existsSync(state) ||
      !portal ||
      !process.env.BASE_URL ||
      !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires an active Phase 5 customer project and its administrator',
  );
  test.setTimeout(360_000);
  const customer = await browser.newContext({ storageState: state!, baseURL: portal! });
  const opened: Signed[] = [];
  async function as(key: string) {
    const signed = await signInAs(browser, baseURL!, key);
    opened.push(signed);
    return signed.page;
  }
  try {
    const title = 'Extend delivery scope ' + Date.now();
    const url = '/projects/' + id;
    const page = await customer.newPage();
    await page.goto(url);
    const changes = page.getByRole('tab', { name: /^Change requests/ });
    await changes.click();
    await page.getByRole('button', { name: 'Submit change request' }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('Title').fill(title);
    await form.getByLabel('Description').fill('Include a second implementation site.');
    await form.getByLabel('Business justification').fill('Support a second warehouse.');
    await form.getByRole('button', { name: 'Submit request' }).click();
    await expect(form).toBeHidden();
    const pm = await as('founder');
    await pm.goto(url + '/change-requests');
    await pm.getByRole('row').filter({ hasText: title }).getByRole('link').click();
    for (const [label, value] of [
      ['Scope impact', 'Add one site'],
      ['Effort (hours)', '12'],
      ['Timeline impact (days)', '2'],
      ['Budget impact', 'Add labour'],
      ['Internal cost impact (NPR)', '1000'],
      ['Margin impact (%)', '1'],
    ] as const)
      await pm.getByLabel(label, { exact: true }).fill(value);
    await chooseOption(selectByLabel(pm, 'Pricing'), 'priced');
    await chooseOption(selectByLabel(pm, 'Currency'), 'NPR');
    await pm.getByLabel('Amount', { exact: true }).fill('150000');
    await pm.getByRole('button', { name: 'Save assessment' }).click();
    await pm.getByRole('button', { name: 'Submit for approval' }).click();
    const dialog = pm.getByRole('dialog');
    const send = dialog.getByRole('button', { name: 'Confirm submission' });
    await expect(send).toBeDisabled();
    const file = {
      name: 'signed-addendum.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('Signed expansion addendum'),
    };
    await dialog.locator('input[type=file]').setInputFiles(file);
    await send.click();
    await expect(dialog).toBeHidden();
    for (const key of ['finance', 'management'])
      await approveInboxRequest(await as(key), title, 'Approved additional site');
    await pm.reload();
    await expect(pm.getByText('Customer approval', { exact: true }).first()).toBeVisible();
    await expect(pm.getByRole('button', { name: 'Apply', exact: true })).toBeHidden();
    await expect(pm.getByRole('heading', { name: 'Applied changes' })).toBeHidden();
    await page.reload();
    await changes.click();
    await page
      .getByRole('article')
      .filter({ hasText: title })
      .getByRole('button', { name: 'Approve or reject' })
      .click();
    const decide = form.getByRole('button', { name: 'Record decision' });
    await expect(decide).toBeDisabled();
    await expect(form.getByText(/price change exceeds NPR 100,000/)).toBeVisible();
    await captureBoth(page, '11-change-addendum');
    await form.getByLabel('Signed PO or addendum').setInputFiles(file);
    await decide.click();
    await expect(form).toBeHidden();
    await pm.reload();
    await pm.getByRole('button', { name: 'Apply', exact: true }).click();
    const tax = selectByLabel(dialog, 'Sales order tax code');
    if (await tax.count()) await chooseOption(tax, { index: 0 });
    await dialog.getByRole('button', { name: 'Confirm application' }).click();
    await expect(dialog).toBeHidden();
    await pm.reload();
    await expect(pm.getByText('Applied', { exact: true }).first()).toBeVisible();
  } finally {
    await Promise.all([customer.close(), ...opened.map((s) => s.context.close())]);
  }
});
