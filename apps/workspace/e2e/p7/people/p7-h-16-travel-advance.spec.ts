import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

const letters = (n: number) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    '',
  );
const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

test('an employee requests a travel advance; the line manager, Accountant and Finance approve', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const day = new Date().toISOString().slice(0, 10);
  const start = addDays(day, 30 + (Date.now() % 200));
  const end = addDays(start, 2);
  const purpose = `E2E trip ${letters(6)}`;
  const opened: Signed[] = [];
  try {
    const fin = await signInAs(browser, app, 'finance');
    opened.push(fin);
    await fin.page.setViewportSize({ width: 1280, height: 800 });
    await test.step('Finance confirms the settlement period', async () => {
      await fin.page.goto('/settings/people/expenses');
      const card = fin.page.getByRole('region', { name: 'Advances' });
      await card.getByLabel('Settle within (days)').fill('30');
      await card.getByRole('button', { name: 'Save' }).click();
      await expect(fin.page.getByText('Advance settings saved.')).toBeVisible();
      await fin.page.reload();
      await expect(card.getByLabel('Settle within (days)')).toHaveValue('30');
    });

    const emp = await signInAs(browser, app, 'employee');
    opened.push(emp);
    await emp.page.setViewportSize({ width: 390, height: 844 });
    await test.step('the employee submits an advance request', async () => {
      await emp.page.goto('/expenses/advances');
      await emp.page.getByRole('link', { name: 'Request advance' }).first().click();
      await emp.page.getByLabel('Purpose').fill(purpose);
      await emp.page.getByLabel('Destination').fill('Pokhara');
      await fillDateField(emp.page, 'Trip starts', start);
      await fillDateField(emp.page, 'Trip ends', end);
      await chooseOption(selectByLabel(emp.page, 'Currency'), 'NPR');
      await emp.page.getByLabel('Amount').fill('5000');
      await chooseOption(selectByLabel(emp.page, 'Cost centre'), { index: 0 });
      await emp.page.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(
        emp.page.getByRole('heading', { level: 1, name: /^Travel advance ADV-/ }),
      ).toBeVisible();
      await expect(emp.page.getByText('Waiting for approval', { exact: true })).toBeVisible();
      await expect(emp.page.getByRole('region', { name: 'Approval' })).toBeVisible();
      await fits(emp.page);
    });
    const title = await emp.page.getByRole('heading', { level: 1 }).textContent();
    const number = title?.match(/ADV-[\w/-]+/)?.[0];
    expect(number).toBeTruthy();

    const mgr = await signInAs(browser, app, 'linemanager');
    opened.push(mgr);
    await mgr.page.setViewportSize({ width: 390, height: 844 });
    await test.step('the line manager approves', async () => {
      await mgr.page.goto(`/inbox?q=${encodeURIComponent(number!)}`);
      await mgr.page.getByRole('link', { name: number!, exact: false }).first().click();
      await mgr.page.getByRole('button', { name: 'Approve' }).click();
      await mgr.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
      await expect(mgr.page).toHaveURL(/\/inbox(\?|$)/);
      await fits(mgr.page);
    });

    const acc = await signInAs(browser, app, 'accountant');
    opened.push(acc);
    await acc.page.setViewportSize({ width: 1280, height: 800 });
    await test.step('the Accountant approves', async () => {
      await acc.page.goto(`/inbox?q=${encodeURIComponent(number!)}`);
      await acc.page.getByRole('link', { name: number!, exact: false }).first().click();
      await acc.page.getByRole('button', { name: 'Approve' }).click();
      await acc.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
      await expect(acc.page).toHaveURL(/\/inbox(\?|$)/);
    });

    await test.step('Finance approves and the employee sees the disbursement handoff', async () => {
      await fin.page.goto(`/inbox?q=${encodeURIComponent(number!)}`);
      await fin.page.getByRole('link', { name: number!, exact: false }).first().click();
      await fin.page.getByRole('button', { name: 'Approve' }).click();
      await fin.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
      await expect(fin.page).toHaveURL(/\/inbox(\?|$)/);
      await emp.page.reload();
      await expect(emp.page.getByText('Approved', { exact: true }).first()).toBeVisible();
      await expect(
        emp.page.getByText('Waiting for Finance to pay out', { exact: true }),
      ).toBeVisible();
      await captureBoth(emp.page, `h16-travel-advance-${shortSha}`);
      await captureBoth(mgr.page, `h16-travel-advance-manager-${shortSha}`);
      await fin.page.goto('/expenses/all?view=advances');
      await expect(fin.page.getByText(number!, { exact: false }).first()).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((session) => session.context.close()));
  }
});
