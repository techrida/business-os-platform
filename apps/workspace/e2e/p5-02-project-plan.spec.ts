import { expect, test, type Request, type Route } from '@playwright/test';
import { signInAs, type Signed } from './helpers/memo-flow';
import { projectId, capture, captureBoth, fits } from './helpers/p5-project';
import { fillDateField } from './helpers/date-fields';
import { approveInboxRequest } from './helpers/fixture-flow';
import { chooseOption, selectByLabel } from './helpers/select';

test.describe.configure({ mode: 'serial' });

test('the PM plans the team and billing milestone, obtains budget approval and activates the project', async ({
  browser,
  baseURL,
}) => {
  const id = projectId();
  test.skip(
    !id || !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires the Phase 5 draft project',
  );
  test.setTimeout(300_000);
  const pm = await signInAs(browser, baseURL!, 'founder');
  let management: Signed | undefined;
  try {
    const { page } = pm;
    const url = '/projects/' + id;
    await page.goto(url);
    const name = await page.getByRole('heading', { level: 1 }).innerText();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByRole('button', { name: 'Add Team Member' })).toBeVisible();
      await capture(page, '03-project-overview');
      await fits(page);
    }
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByRole('button', { name: 'Add Team Member' }).click();
    const memberBox = page.getByRole('combobox', { name: 'Team Member', exact: true });
    await memberBox.click();
    await memberBox.fill('Dev Sales');
    await page
      .getByRole('option')
      .filter({ has: page.getByText('Dev Sales', { exact: true }) })
      .first()
      .click();
    await page.getByLabel('Project Role').fill('Implementation');
    await fillDateField(page, 'Joined On', '2026-01-01');
    await page.getByRole('button', { name: 'Add Member', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Dev Sales', exact: true })).toBeVisible();
    await page.goto(url + '/milestones');
    await page.getByRole('button', { name: /New milestone/i }).click();
    await page.getByLabel('Title', { exact: true }).fill('Delivery acceptance');
    await page.getByRole('checkbox', { name: 'Customer visible' }).check();
    await chooseOption(selectByLabel(page, /Billing schedule line/), { label: /Schedule line #2/ });
    await page.getByRole('button', { name: 'Create milestone' }).click();
    await expect(page.getByText('Schedule line #2', { exact: true })).toBeVisible();
    const delivery = page.getByRole('article').filter({ hasText: 'Delivery acceptance' });
    await delivery.getByRole('button', { name: 'Edit milestone' }).click();
    const milestoneDialog = page.getByRole('dialog');
    await chooseOption(selectByLabel(milestoneDialog, 'Status'), { label: 'Delivered' });
    await milestoneDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(milestoneDialog).toBeHidden();
    await captureBoth(page, '18-billing-milestone');
    await page.goto(url + '/budget');
    await page.getByLabel('Description', { exact: true }).fill('Implementation labour');
    await page.getByLabel('Amount', { exact: true }).fill('1000');
    // Save refreshes the page's server data. Hold that refresh until the confirm dialog is open, so the slow-refresh
    // order a loaded runner sometimes produces happens on every run: the refresh must not close the dialog.
    const budgetPath = new URL(url + '/budget', baseURL).pathname;
    const isRefresh = (request: Request) =>
      new URL(request.url()).pathname === budgetPath &&
      request.headers()['rsc'] === '1' &&
      !request.headers()['next-router-prefetch'];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const onBudget = (target: URL) => target.pathname === budgetPath;
    const holdRefresh = async (route: Route) => {
      if (isRefresh(route.request())) await held;
      await route.fallback();
    };
    await page.route(onBudget, holdRefresh);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toBeVisible();
    const budget = page.locator('[data-server-refreshes]');
    const before = await budget.getAttribute('data-server-refreshes');
    release();
    await expect(budget).not.toHaveAttribute('data-server-refreshes', before!);
    await page.unroute(onBudget, holdRefresh);
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await captureBoth(page, '19-budget-approval');
    management = await signInAs(browser, baseURL!, 'management');
    await approveInboxRequest(management.page, name, 'Baseline approved');
    await page.goto(url);
    for (const action of ['Mark as Planned', 'Activate Project']) {
      await page.getByRole('button', { name: action, exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: action, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
    }
    await page.reload();
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
  } finally {
    await management?.context.close();
    await pm.context.close();
  }
});
