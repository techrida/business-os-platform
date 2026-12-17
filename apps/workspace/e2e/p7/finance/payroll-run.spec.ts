// Payroll run browser check (P7 F30, B1): a locked register for a month, salaries in force, then the Founder
// creates a run, calculates it in the worker, sees the payslips and Problems panel, and submits it for approval.
// Re-runnable: uses a fresh month label not already used by a run, unique payroll codes and skips salary setup when
// the demo employees already have a current salary.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { approveInboxRequest } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

function suffix(): string {
  return Array.from({ length: 4 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');
}

async function addComponent(page: Page, code: string, name: string): Promise<void> {
  await page.goto('/payroll/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Payroll setup' })).toBeVisible();
  await page.getByRole('button', { name: 'New component', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Code', { exact: true }).fill(code);
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await chooseOption(selectByLabel(dialog, 'Kind'), 'earning');
  await chooseOption(selectByLabel(dialog, 'Worked out by'), 'fixed');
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

/** Gives every demo employee without a salary a current one through the real salary-change approval. */
async function ensureSalaries(browser: Parameters<typeof signInAs>[0], app: string): Promise<void> {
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
    const missing: { href: string; name: string }[] = [];
    for (const href of hrefs) {
      await page.goto(href);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if ((await page.getByText('No salary yet.').count()) > 0) {
        missing.push({
          href,
          name: (await page.getByRole('heading', { level: 1 }).innerText()).trim(),
        });
      }
    }
    if (missing.length === 0) return;

    await addComponent(page, code, componentName);
    await addStructure(page, structureName, componentLabel);

    finance2 = await signInAs(browser, app, 'finance2');
    founder = await signInAs(browser, app, 'founder');
    for (const employee of missing) {
      await page.goto(employee.href);
      await expect(page.getByRole('button', { name: 'Change salary', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Change salary', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await fillDateField(page, 'From', '2026-01-01');
      await chooseOption(selectByLabel(dialog, 'Salary structure'), { label: structureName });
      await dialog.getByLabel(componentLabel, { exact: true }).fill('20000.00');
      await dialog.getByLabel('Reason', { exact: true }).fill('E2E payroll run setup');
      await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });
      await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

      await approveInboxRequest(finance2.page, employee.name, 'Salary checked');
      await approveInboxRequest(founder.page, employee.name, 'Salary approved');
    }
  } finally {
    await finance.context.close();
    await finance2?.context.close();
    await founder?.context.close();
  }
}

/** Locks one ended attendance period not yet used by a payroll run and a clean locked register for it. */
async function lockedRegister(
  browser: Parameters<typeof signInAs>[0],
  app: string,
  usedLabels: ReadonlySet<string>,
): Promise<string> {
  const hrHead = await signInAs(browser, app, 'hrhead');
  const hrStaff = await signInAs(browser, app, 'hrstaff');
  try {
    const headPage = hrHead.page;
    await headPage.goto('/attendance/periods');
    await expect(headPage.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible();
    const table = headPage.getByRole('table', { name: 'Attendance periods' });
    await expect(table).toBeVisible();
    const rows = table.getByRole('row');
    let chosen = '';
    for (let i = 1; i < (await rows.count()); i += 1) {
      const row = rows.nth(i);
      const label = (await row.locator('td').first().innerText()).trim();
      if (label === '' || usedLabels.has(label)) continue;
      const locked = (await row.getByText('Locked', { exact: true }).count()) > 0;
      const lockButton = row.getByRole('button', { name: 'Lock', exact: true });
      if (!locked && (await lockButton.count()) === 0) continue;
      chosen = label;
      if (!locked) {
        await lockButton.click();
        const dialog = headPage.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
        await expect(
          table.getByRole('row').filter({ hasText: label }).getByText('Locked', { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
      }
      break;
    }
    if (chosen === '') throw new Error('no unused ended attendance period to lock');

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

  await ensureSalaries(browser, app);

  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;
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

    const monthLabel = await lockedRegister(browser, app, used);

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
      await expect(page.getByRole('region', { name: 'Problems' })).toBeVisible();
      await expect(page.getByText('Calculating. Reload in a moment.')).toHaveCount(0);
    }).toPass({ timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Payslips' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Payslips' }).getByRole('table', { name: 'Payslips' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const submitDialog = page.getByRole('dialog');
    await expect(submitDialog).toBeVisible();
    await submitDialog.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(submitDialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole('region', { name: 'Approval' })).toBeVisible();

    await captureBoth(page, 'f30-payroll-run');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await founder.context.close();
  }
});
