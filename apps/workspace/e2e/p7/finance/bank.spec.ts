import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test.describe.configure({ mode: 'serial' });

const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
const bankName = `E2E Bank ${suffix}`;
const cashName = `E2E Cash ${suffix}`;
const chequeNo = `E2E${suffix}`;
const last4 = String(Math.floor(Math.random() * 10_000)).padStart(4, '0');
let bankAccountId = '';

async function accountIdFromBankPage(page: Page): Promise<string> {
  const href = await page.getByRole('link', { name: bankName, exact: true }).getAttribute('href');
  const id = /\/accounting\/bank\/([0-9a-f-]{36})/.exec(href ?? '')?.[1];
  expect(id, 'the bank account link carries its own record id').toBeTruthy();
  return id!;
}

test('X1 cash accounts, a confirmed bank entry, a cheque and the payroll mark', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(900_000);
  const base = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  const as = async (persona: string): Promise<Page> => {
    const signed = await signInAs(browser, base, persona);
    opened.push(signed);
    return signed.page;
  };

  try {
    const finance = await as('finance');
    await finance.goto('/settings/company-accounts');
    const bankForm = finance.getByRole('form', { name: 'Add a bank account' });
    await bankForm.getByLabel('Name', { exact: true }).fill(bankName);
    await bankForm.getByLabel('Bank name', { exact: true }).fill('E2E Bank');
    await bankForm.getByLabel('Last four characters of the account number').fill(last4);
    await bankForm.getByRole('button', { name: 'Add bank account', exact: true }).click();
    await expect(finance.getByText(`Added ${bankName}.`)).toBeVisible();

    const cashForm = finance.getByRole('form', { name: 'Add a cash account' });
    await cashForm.getByLabel('Name', { exact: true }).fill(cashName);
    await cashForm.getByRole('button', { name: 'Add cash account', exact: true }).click();
    await expect(finance.getByText(`Added ${cashName}.`)).toBeVisible();

    const accountant = await as('accountant');
    await accountant.goto('/accounting/bank');
    await expect(accountant.getByRole('link', { name: bankName, exact: true })).toBeVisible();
    await expect(accountant.getByRole('link', { name: cashName, exact: true })).toBeVisible();
    bankAccountId = await accountIdFromBankPage(accountant);
    await accountant.getByRole('button', { name: 'New bank entry', exact: true }).click();
    const entry = accountant.getByRole('dialog', { name: 'New bank entry' });
    await chooseOption(selectByLabel(entry, 'Kind'), 'cash_withdrawal');
    await chooseOption(selectByLabel(entry, 'From account'), { label: bankName });
    await chooseOption(selectByLabel(entry, 'To account'), { label: cashName });
    await entry.getByLabel('Amount', { exact: true }).fill('500.00');
    await entry.getByRole('button', { name: 'Record entry', exact: true }).click();
    await expect(
      entry.getByText('The entry was recorded. A second person must confirm it.'),
    ).toBeVisible();
    await entry.getByRole('button', { name: 'Done', exact: true }).click();
    const waiting = accountant
      .getByRole('table', { name: 'Bank entries waiting for confirmation' })
      .getByRole('row')
      .filter({ hasText: bankName });
    await expect(waiting).toBeVisible();
    await expect(waiting.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);

    const confirmer = await as('finance');
    await confirmer.goto('/accounting/bank');
    const pending = confirmer
      .getByRole('table', { name: 'Bank entries waiting for confirmation' })
      .getByRole('row')
      .filter({ hasText: bankName });
    await pending.getByRole('button', { name: 'Confirm', exact: true }).click();
    const confirm = confirmer.getByRole('dialog', { name: 'Confirm' });
    await confirm.getByRole('button', { name: 'Confirm entry', exact: true }).click();
    await expect(confirm.getByText('The entry was confirmed and numbered.')).toBeVisible();
    await confirm.getByRole('button', { name: 'Done', exact: true }).click();
    const recent = confirmer
      .getByRole('table', { name: 'Recent bank entries' })
      .getByRole('row')
      .filter({ hasText: bankName });
    await expect(recent.getByText(/^BE-/)).toBeVisible();

    await confirmer.goto(`/accounting/bank/${bankAccountId}?kind=bank`);
    await confirmer.getByRole('link', { name: 'Cheque register', exact: true }).click();
    await confirmer.getByRole('button', { name: 'Register cheque', exact: true }).click();
    const register = confirmer.getByRole('dialog', { name: 'Register cheque' });
    await register.getByRole('radio', { name: 'Received', exact: true }).click();
    await register.getByLabel('Cheque number', { exact: true }).fill(chequeNo);
    await register.getByLabel('Amount', { exact: true }).fill('500.00');
    await register.getByLabel('Party', { exact: true }).fill('Dev Customer Co');
    await register.getByRole('button', { name: 'Register cheque', exact: true }).click();
    await expect(register.getByText('The cheque was registered.')).toBeVisible();
    await register.getByRole('button', { name: 'Done', exact: true }).click();
    const cheque = confirmer
      .getByRole('table', { name: 'Cheque register' })
      .getByRole('row')
      .filter({ hasText: chequeNo });
    await expect(cheque).toBeVisible();
    await cheque.getByRole('button', { name: 'Clear', exact: true }).click();
    const clear = confirmer.getByRole('dialog', { name: 'Clear' });
    await clear.getByRole('button', { name: 'Mark cleared', exact: true }).click();
    await expect(clear.getByText('The cheque was marked cleared.')).toBeVisible();
    await clear.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(
      confirmer
        .getByRole('table', { name: 'Cheque register' })
        .getByText('Cleared', { exact: true }),
    ).toBeVisible();

    const founder = await as('founder');
    await founder.goto('/settings/company-accounts');
    const payroll = founder.getByRole('checkbox', { name: `Payroll account: ${bankName}` });
    await payroll.check();
    await expect(payroll).toBeChecked();
    await expect(founder.getByText(`${bankName} is now a payroll account.`)).toBeVisible();
    try {
      await confirmer.goto('/accounting/bank');
      await expect(confirmer.getByRole('link', { name: bankName, exact: true })).toHaveCount(0);
      await founder.goto('/accounting/bank');
      await expect(founder.getByRole('link', { name: bankName, exact: true })).toBeVisible();
      await expect(founder.getByText('Payroll account', { exact: true })).toBeVisible();
    } finally {
      await founder.goto('/settings/company-accounts');
      const marked = founder.getByRole('checkbox', { name: `Payroll account: ${bankName}` });
      if (await marked.isChecked()) await marked.uncheck();
      await expect(marked).not.toBeChecked();
    }

    await confirmer.goto('/payments/unassigned');
    await expect(
      confirmer.getByRole('heading', { level: 1, name: 'Unassigned receipts', exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});

test('X2 bank pages fit a phone', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  expect(bankAccountId, 'X1 creates the bank account for this phone check').not.toBe('');
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [path, evidence] of [
      ['/accounting/bank', 'f17-bank-list'],
      [`/accounting/bank/${bankAccountId}?kind=bank`, 'f17-bank-book'],
      ['/payments/unassigned', 'f17-unassigned-receipts'],
    ] as const) {
      await page.goto(path);
      await fits(page);
      await capture(page, evidence);
    }
  } finally {
    await finance.context.close();
  }
});
