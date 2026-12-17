import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { fillDateField } from '../../helpers/date-fields';
import { chooseOption, selectByLabel } from '../../helpers/select';

function todayInKathmandu(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

test('an accountant reconciles a bank account and finance approves it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  const as = async (persona: string): Promise<Page> => {
    const signed = await signInAs(browser, app, persona);
    opened.push(signed);
    return signed.page;
  };
  const suffix = randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase();
  const accountName = `Recon ${suffix}`;

  try {
    // There is no Workspace route handler for company bank accounts, and p7Api only calls those handlers.
    const founder = await as('founder');
    await founder.goto('/settings/company-accounts');
    const bankForm = founder.getByRole('form', { name: 'Add a bank account' });
    await bankForm.getByLabel('Name', { exact: true }).fill(accountName);
    await bankForm.getByLabel('Bank name', { exact: true }).fill('Test Bank');
    await bankForm.getByLabel('Last four characters of the account number').fill('7731');
    await bankForm.getByRole('button', { name: 'Add bank account', exact: true }).click();
    await expect(founder.getByText(`Added ${accountName}.`)).toBeVisible();

    const accountant = await as('accountant');
    await accountant.goto('/accounting/bank/reconciliations');
    await expect(
      accountant.getByRole('heading', { level: 1, name: 'Reconciliation', exact: true }),
    ).toBeVisible();
    await accountant.getByRole('button', { name: 'Start reconciliation', exact: true }).click();
    const start = accountant.getByRole('dialog', { name: 'Start a reconciliation' });
    await chooseOption(selectByLabel(start, 'Bank account'), { label: `${accountName} (NPR)` });
    await fillDateField(accountant, 'Statement date', todayInKathmandu());
    await start.getByLabel('Statement balance', { exact: true }).fill('0');
    await start.getByRole('button', { name: 'Start', exact: true }).click();

    await expect(accountant).toHaveURL(
      /\/accounting\/bank\/[0-9a-f-]{36}\/reconcile\/[0-9a-f-]{36}$/i,
    );
    const detailPath = new URL(accountant.url()).pathname;
    const totals = accountant.locator('dl[aria-label="Reconciliation totals"]');
    await expect(totals.getByText('Statement balance', { exact: true })).toBeVisible();
    await expect(totals.getByText('Book balance', { exact: true })).toBeVisible();
    await expect(totals.getByText('Difference', { exact: true })).toBeVisible();
    await expect(totals.getByText(/0\.00/)).toHaveCount(3);
    await accountant.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(accountant.getByText(/Waiting for approval/).first()).toBeVisible();
    await expect(accountant.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    await accountant.setViewportSize({ width: 390, height: 844 });
    await fits(accountant);

    const finance = await as('finance');
    await finance.goto(detailPath);
    await finance.getByRole('button', { name: 'Approve', exact: true }).click();
    const approval = finance.getByRole('dialog', { name: 'Approve request' });
    await approval
      .getByPlaceholder('Anything the requester should know')
      .fill('Reconciliation checked.');
    await approval.getByRole('button', { name: 'Approve', exact: true }).click();
    await finance.waitForURL(/\/inbox\?decided=approve/);
    await finance.goto(detailPath);
    await expect(finance.getByText(/· Approved/)).toBeVisible();
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});
