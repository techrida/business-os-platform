// Payroll run browser check (P7 F30, B1): a locked register for a month, salaries in force, then Finance
// creates a run, calculates it in the worker, sees the payslips and Problems panel, and submits it for approval.
// Re-runnable: uses a fresh ended fiscal period not already used by a run, unique payroll codes and skips salary
// setup when the demo employees already have a current salary.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { approveInboxRequest } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

interface EndedFiscalPeriod {
  name: string;
  startDate: string;
  endDate: string;
  bsYear: string;
}

function kathmanduToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

function suffix(): string {
  return Array.from({ length: 4 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');
}

async function addComponent(
  page: Page,
  code: string,
  name: string,
  effectiveFrom: string,
): Promise<void> {
  await page.goto('/payroll/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
  await page.getByRole('button', { name: 'New component', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Code', { exact: true }).fill(code);
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await chooseOption(selectByLabel(dialog, 'Kind'), 'earning');
  await chooseOption(selectByLabel(dialog, 'Worked out by'), 'fixed');
  await fillDateField(page, 'Starts on', effectiveFrom);
  await dialog.getByRole('button', { name: 'Add component', exact: true }).click();
  await expect(dialog.getByText(`${code} added.`)).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function addStructure(page: Page, name: string, componentLabel: string): Promise<void> {
  await page.goto('/payroll/structures');
  await expect(page.getByRole('heading', { level: 1, name: 'Salary structures' })).toBeVisible();
  await page.getByRole('button', { name: 'New structure', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  const checkbox = dialog.getByRole('checkbox', { name: componentLabel });
  await checkbox.click();
  const checkboxName = await checkbox
    .locator('xpath=following-sibling::input[@name][1]')
    .getAttribute('name');
  const componentIndex = /component:(\d+):componentId/.exec(checkboxName ?? '')?.[1];
  expect(componentIndex, 'selected component has a matching amount field').toBeDefined();
  await dialog.locator(`input[name="component:${componentIndex}:defaultAmount"]`).fill('20000.00');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(
    page
      .getByRole('table', { name: 'Salary structures' })
      .getByRole('row')
      .filter({ hasText: name }),
  ).toBeVisible();
}

/** Ensures a fiscal year exists and returns ended, non-hard-closed periods sorted newest first. */
async function endedFiscalPeriods(page: Page): Promise<EndedFiscalPeriod[]> {
  const today = kathmanduToday();
  await page.goto('/accounting/periods');
  await expect(page.getByRole('heading', { level: 1, name: 'Periods' })).toBeVisible();
  const empty = page.getByRole('heading', {
    name: 'No fiscal year yet. Create the first one to date documents into periods.',
  });
  if (await empty.isVisible()) {
    await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No fiscal year yet.' })).toHaveCount(0);
  }
  const tables = page.getByRole('table', { name: /Periods of fiscal year/ });
  await expect(tables.first()).toBeVisible();
  const found: EndedFiscalPeriod[] = [];
  for (let tableIndex = 0; tableIndex < (await tables.count()); tableIndex += 1) {
    const rows = tables.nth(tableIndex).getByRole('row');
    for (let rowIndex = 1; rowIndex < (await rows.count()); rowIndex += 1) {
      const cells = await rows.nth(rowIndex).getByRole('cell').allInnerTexts();
      const name = (cells[0] ?? '').trim();
      const dates = /^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec((cells[1] ?? '').trim());
      const status = (cells[2] ?? '').trim();
      const yearMatch = /\b(\d{4})$/.exec(name);
      if (dates && yearMatch && status !== 'Hard closed' && dates[2]! < today) {
        found.push({
          name,
          startDate: dates[1]!,
          endDate: dates[2]!,
          bsYear: yearMatch[1]!,
        });
      }
    }
  }
  return found.sort((a, b) => b.startDate.localeCompare(a.startDate));
}

/** Gives every demo employee without a salary a current one through the real salary-change approval. */
async function ensureSalaries(
  browser: Parameters<typeof signInAs>[0],
  app: string,
  effectiveFrom: string,
): Promise<void> {
  const finance = await signInAs(browser, app, 'finance');
  const r = suffix();
  const R = r.toUpperCase();
  const code = `BAS_${R}`;
  const componentName = `Basic salary ${r}`;
  const structureName = `Staff ${r}`;
  const componentLabel = `${code} ${componentName}`;
  let finance2: Signed | null = null;
  let founder: Signed | null = null;
  try {
    const { page } = finance;
    await page.goto('/payroll/employees');
    await expect(page.getByRole('heading', { level: 1, name: 'Salaries' })).toBeVisible();
    const links = page
      .getByRole('table', { name: 'Salaries' })
      .locator('tbody a[href^="/payroll/employees/"]');
    await expect(links.first()).toBeVisible();
    const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? ''));
    const missing: { href: string; name: string; pending: boolean }[] = [];
    for (const href of hrefs) {
      await page.goto(href);
      await expect(
        page.getByRole('heading', { level: 2, name: 'Current salary', exact: true }),
      ).toBeVisible();
      if ((await page.getByText('No salary yet.').count()) > 0) {
        missing.push({
          href,
          name: (await page.getByRole('heading', { level: 1 }).innerText()).trim(),
          pending: (await page.getByRole('heading', { name: 'Waiting for approval' }).count()) > 0,
        });
      }
    }
    if (missing.length === 0) return;

    if (missing.some((employee) => !employee.pending)) {
      await addComponent(page, code, componentName, effectiveFrom);
      await addStructure(page, structureName, componentLabel);
    }

    finance2 = await signInAs(browser, app, 'finance2');
    founder = await signInAs(browser, app, 'founder');
    for (const employee of missing) {
      if (!employee.pending) {
        await page.goto(employee.href);
        await expect(
          page.getByRole('button', { name: 'Change salary', exact: true }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Change salary', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await fillDateField(page, 'From', effectiveFrom);
        await chooseOption(selectByLabel(dialog, 'Salary structure'), { label: structureName });
        await dialog.getByLabel(componentLabel, { exact: true }).fill('20000.00');
        await dialog.getByLabel('Reason', { exact: true }).fill('E2E payroll run setup');
        await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
        await expect(dialog).toBeHidden({ timeout: 30_000 });
        await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
      }

      await approveInboxRequest(finance2.page, employee.name, 'Salary checked');
      await approveInboxRequest(founder.page, employee.name, 'Salary approved');
    }
  } finally {
    await finance.context.close();
    await finance2?.context.close();
    await founder?.context.close();
  }
}

/** Locks the chosen ended attendance period and a clean locked payroll-input register for it. */
async function lockedRegister(
  browser: Parameters<typeof signInAs>[0],
  app: string,
  target: EndedFiscalPeriod,
): Promise<string> {
  const hrHead = await signInAs(browser, app, 'hrhead');
  const hrStaff = await signInAs(browser, app, 'hrstaff');
  try {
    const headPage = hrHead.page;
    await headPage.goto(`/attendance/periods?bsYear=${target.bsYear}`);
    await expect(headPage.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
    const table = headPage.getByRole('table', { name: 'Attendance periods' });
    await expect(table).toBeVisible();
    const row = table.getByRole('row').filter({ hasText: target.name }).first();
    await expect(row).toBeVisible();
    const locked = (await row.getByText('Locked', { exact: true }).count()) > 0;
    if (!locked) {
      const lockButton = row.getByRole('button', { name: 'Lock', exact: true });
      await expect(lockButton).toBeVisible();
      await lockButton.click();
      const dialog = headPage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
      await expect(
        table
          .getByRole('row')
          .filter({ hasText: target.name })
          .getByText('Locked', { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
    }
    const chosen = target.name;

    const staffPage = hrStaff.page;
    await staffPage.goto('/payroll-inputs');
    await expect(staffPage.getByRole('heading', { level: 1, name: 'Payroll' })).toBeVisible();
    const registers = staffPage.getByRole('table', { name: 'Payroll registers' });
    const liveRow = registers
      .getByRole('row')
      .filter({ hasText: chosen })
      .filter({ hasText: /Draft|Locked/ })
      .first();
    if ((await liveRow.count()) > 0) {
      await liveRow.getByRole('link').first().click();
    } else {
      await staffPage.getByRole('button', { name: 'Build', exact: true }).click();
      const dialog = staffPage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Build payroll inputs' })).toBeVisible();
      await chooseOption(selectByLabel(dialog, 'Attendance period'), { label: chosen });
      await dialog.getByRole('button', { name: 'Build', exact: true }).click();
    }
    await expect(staffPage).toHaveURL(/\/payroll-inputs\/[0-9a-f-]+$/);
    await expect(
      staffPage.getByRole('heading', { level: 1, name: /^Payroll inputs: / }),
    ).toBeVisible();
    await expect(staffPage.getByText(/Status: (Draft|Locked)/)).toBeVisible();
    const registerUrl = staffPage.url();
    const alreadyLocked = (await staffPage.getByText('Status: Locked').count()) > 0;
    if (!alreadyLocked) {
      for (let remaining = 10; remaining > 0; remaining -= 1) {
        const waive = staffPage.getByRole('button', { name: 'Waive', exact: true });
        const count = await waive.count();
        if (count === 0) break;
        await waive.first().click();
        const dialog = staffPage.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('Reason', { exact: true }).fill('E2E waiver');
        await dialog.getByRole('button', { name: 'Waive', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect
          .poll(
            async () => await staffPage.getByRole('button', { name: 'Waive', exact: true }).count(),
          )
          .toBeLessThan(count);
      }
      await expect(staffPage.getByRole('button', { name: 'Waive', exact: true })).toHaveCount(0);
      await headPage.goto(registerUrl);
      await expect(
        headPage.getByRole('heading', { level: 1, name: /^Payroll inputs: / }),
      ).toBeVisible();
      await expect(headPage.getByText('Status: Draft')).toBeVisible();
      await headPage.getByRole('button', { name: 'Lock', exact: true }).click();
      const dialog = headPage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
      await expect(headPage.getByText('Status: Locked')).toBeVisible();
    }
    return chosen;
  } finally {
    await hrHead.context.close();
    await hrStaff.context.close();
  }
}

test('prepare a payroll run to approval', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';

  // Finance holds payroll.run.prepare via DEMO_PAYROLL_GRANTS; submitting as Finance leaves finance2
  // eligible for step 1 (finance) and founder eligible for step 2 (founder) under SoD.
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    const endedPeriods = await endedFiscalPeriods(page);

    await page.goto('/payroll/runs');
    await expect(page.getByRole('heading', { level: 1, name: 'Payroll runs' })).toBeVisible();
    const used = new Set<string>();
    const runsTable = page.getByRole('table', { name: 'Payroll runs' });
    if ((await runsTable.count()) > 0) {
      const cells = runsTable.locator('tbody tr td:first-child');
      for (let i = 0; i < (await cells.count()); i += 1) {
        used.add((await cells.nth(i).innerText()).trim());
      }
    }

    const targetPeriod = endedPeriods.find((period) => !used.has(period.name));
    if (!targetPeriod) throw new Error('no unused ended fiscal period for payroll run');

    await ensureSalaries(browser, app, targetPeriod.startDate);
    const monthLabel = await lockedRegister(browser, app, targetPeriod);

    await page.goto('/payroll/runs');
    await expect(page.getByRole('heading', { level: 1, name: 'Payroll runs' })).toBeVisible();
    await page.getByRole('button', { name: 'New run', exact: true }).click();
    const newDialog = page.getByRole('dialog');
    await expect(newDialog).toBeVisible();
    await chooseOption(selectByLabel(newDialog, 'Month'), { label: monthLabel });
    await chooseOption(selectByLabel(newDialog, 'Kind'), 'regular');
    await newDialog
      .getByRole('checkbox', { name: 'Trial run (cannot be paid or published)' })
      .click();
    await newDialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(newDialog).toBeHidden({ timeout: 30_000 });

    const row = page
      .getByRole('table', { name: 'Payroll runs' })
      .getByRole('row')
      .filter({ hasText: monthLabel })
      .first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.getByRole('link').first().click();
    await expect(
      page.getByRole('heading', { level: 1, name: `Payroll run ${monthLabel} v1` }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Calculate', exact: true }).click();
    const calcDialog = page.getByRole('dialog');
    await expect(calcDialog).toBeVisible();
    await calcDialog.getByRole('button', { name: 'Calculate', exact: true }).click();
    await expect(calcDialog).toBeHidden({ timeout: 30_000 });

    await expect(async () => {
      await page.reload();
      await expect(page.getByRole('region', { name: 'Problems', exact: true })).toBeVisible();
      await expect(page.getByText('Calculating. Reload in a moment.')).toHaveCount(0);
    }).toPass({ timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Payslips', exact: true })).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Payslips', exact: true })
        .getByRole('table', { name: 'Payslips' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const submitDialog = page.getByRole('dialog');
    await expect(submitDialog).toBeVisible();
    await submitDialog.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(submitDialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole('region', { name: 'Approval', exact: true })).toBeVisible();

    await captureBoth(page, 'f30-payroll-run');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await finance.context.close();
  }
});
