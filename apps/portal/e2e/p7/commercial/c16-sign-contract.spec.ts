import { expect, test } from '@playwright/test';

import { getJson } from '../../../../workspace/e2e/helpers/api';
import { signInAs } from '../../../../workspace/e2e/helpers/memo-flow';
import { mailOrigin, sentTo, waitForMessage } from '../../../../workspace/e2e/helpers/mailpit';

test.describe.configure({ mode: 'serial' });

const NEEDS = [
  'PORTAL_E2E_BASE_URL',
  'BASE_URL',
  'PORTAL_E2E_CUSTOMER_ADMIN_STATE',
  'PORTAL_E2E_SIGN_CONTRACT_ID',
  'BOS_DEV_PERSONAS_FILE',
] as const;

function requireFixture(): string {
  for (const name of NEEDS) {
    expect(
      process.env[name],
      `${name} is written by .github/qa/export-ids.sh or the qa workflow`,
    ).toBeTruthy();
  }
  return process.env.PORTAL_E2E_SIGN_CONTRACT_ID!;
}

test('staff sends the C16 signing fixture to the customer admin', async ({ browser }) => {
  test.setTimeout(240_000);
  const id = requireFixture();
  const staff = await signInAs(browser, process.env.BASE_URL!, 'management');
  try {
    await staff.page.goto(`/contracts/${id}`);
    let sent = false;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await staff.page.getByRole('button', { name: 'Send for signature' }).click();
      const dialog = staff.page.getByRole('dialog', { name: 'Send for signature' });
      const customerSelect = dialog.getByLabel('Customer signers');
      const companySelect = dialog.getByLabel('Company signatory');
      const customerOption = await customerSelect
        .locator('option')
        .filter({ hasText: 'customer_admin@dev.bos.test' })
        .getAttribute('value');
      const companyOption = await companySelect
        .locator('option')
        .filter({ hasText: 'management@dev.bos.test' })
        .getAttribute('value');
      expect(customerOption).toBeTruthy();
      expect(companyOption).toBeTruthy();
      if (customerOption === null || companyOption === null) {
        throw new Error('A C16 signer choice is missing from the send dialog.');
      }
      await customerSelect.selectOption(customerOption);
      await companySelect.selectOption(companyOption);
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();
      const signers = staff.page.getByRole('table', { name: 'Signers' });
      if (await signers.isVisible().catch(() => false)) {
        sent = true;
        break;
      }
      await staff.page.keyboard.press('Escape');
      await staff.page.waitForTimeout(5_000);
      await staff.page.reload();
    }
    expect(sent, 'the contract should become available for signing').toBe(true);
    const signers = staff.page.getByRole('table', { name: 'Signers' });
    await expect(signers.getByRole('row')).toHaveCount(3);
    await expect(
      signers.getByRole('row').filter({ hasText: 'customer_admin@dev.bos.test' }),
    ).toContainText('Waiting');
  } finally {
    await staff.context.close();
  }
});

test('the signing page and controls fit a phone viewport', async ({ browser }) => {
  test.setTimeout(240_000);
  const id = requireFixture();
  const customer = await browser.newContext({
    storageState: process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE!,
    baseURL: process.env.PORTAL_E2E_BASE_URL!,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await customer.newPage();
    await page.goto(`/contracts/${id}/sign`);
    await expect(page.getByRole('heading', { name: /Sign contract/ })).toBeVisible();
    await expect(page.getByText(/Signing as/)).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Type your name' })).toBeVisible();
    const sign = page.getByRole('button', { name: 'Sign contract', exact: true });
    await expect(sign).toBeVisible();
    await expect(sign).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await customer.close();
  }
});

test('the customer signs with the emailed code and can download the contract', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const id = requireFixture();
  const customer = await browser.newContext({
    storageState: process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE!,
    baseURL: process.env.PORTAL_E2E_BASE_URL!,
  });
  try {
    const page = await customer.newPage();
    await page.goto(`/contracts/${id}/sign`);
    await page.getByLabel('Type your name').fill('Dev Customer Admin');
    await page.getByRole('checkbox', { name: 'I have read and agree to this contract' }).click();
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    const message = await waitForMessage(
      (item) =>
        sentTo(item, 'customer_admin@dev.bos.test') && Date.parse(item.Created) >= since - 5_000,
      'the signing code',
    );
    const full = await getJson<{ Text: string }>(`${mailOrigin()}/api/v1/message/${message.ID}`);
    const code = /\b(\d{6})\b/.exec(full.Text)?.[1];
    expect(code, 'the signing message must include a six digit code').toBeTruthy();
    await page.getByLabel('Code').fill(code!);
    await page.getByRole('button', { name: 'Sign contract', exact: true }).click();
    await expect(page.getByText('You signed this contract.')).toBeVisible();
    const download = page.getByRole('link', { name: 'Download PDF' });
    const response = await page.request.get(
      new URL((await download.getAttribute('href')) ?? '', process.env.PORTAL_E2E_BASE_URL).href,
    );
    expect(response.status()).toBe(200);
  } finally {
    await customer.close();
  }
});

test('the signed contract is listed for the customer', async ({ browser }) => {
  test.setTimeout(240_000);
  const id = requireFixture();
  const customer = await browser.newContext({
    storageState: process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE!,
    baseURL: process.env.PORTAL_E2E_BASE_URL!,
  });
  try {
    const page = await customer.newPage();
    await page.goto('/contracts');
    await expect(page.getByRole('heading', { level: 1, name: 'Contracts' })).toBeVisible();

    const contractLink = page
      .getByRole('table', { name: 'Your contracts' })
      .getByRole('link', { name: 'CON-QA-SIGN-1', exact: true });
    await expect(contractLink).toHaveAttribute('href', `/contracts/${id}`);
    await contractLink.click();

    await expect(
      page.getByRole('heading', { level: 1, name: 'CON-QA-SIGN-1', exact: true }),
    ).toBeVisible();
    const signers = page.getByRole('region', { name: 'Signers', exact: true });
    await expect(signers).toBeVisible();
    const customerSigner = signers.getByRole('listitem').filter({ hasText: 'Your company' });
    await expect(customerSigner).toContainText('Signed');

    const nav = page.getByRole('navigation', { name: 'Customer portal', exact: true });
    await expect(nav.getByRole('link', { name: 'Contracts', exact: true })).toBeVisible();
  } finally {
    await customer.close();
  }
});
