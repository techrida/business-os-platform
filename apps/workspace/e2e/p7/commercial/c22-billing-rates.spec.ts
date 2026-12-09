// C22: a project's billing rates. The Founder (finance and management hold project.billing_rates.manage) adds an
// anyone-on-the-project rate starting a year ahead, so reruns do not overlap an earlier run's open rate, and sees it
// listed. Screens at 1280 and 390 go to BOS_E2E_P5_EVIDENCE_DIR.
import { execFileSync } from 'node:child_process';

import { expect, test, type Locator } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits, projectId } from '../../helpers/p5-project';

function shortSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'local';
  }
}

/** Types an ISO date into a date picker's year, month and day segments. */
async function typeDate(group: Locator, [year, month, day]: string[]) {
  for (const [segment, digits] of [
    ['year', year!],
    ['month', month!],
    ['day', day!],
  ] as const) {
    await group.locator(`[data-type="${segment}"]`).pressSequentially(digits);
  }
}

test('E1 finance adds a project billing rate and sees it listed', async ({ browser, baseURL }) => {
  const id = projectId();
  test.skip(
    !id || !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires a Phase 5 project',
  );
  test.setTimeout(120_000);
  const { page, context } = await signInAs(browser, baseURL!, 'founder');
  try {
    await page.goto(`/projects/${id}/billing-rates`);
    await expect(page.getByRole('link', { name: 'Billing rates', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // An open-ended anyone rate from an earlier run overlaps any later start, so end it first; then start the day after
    // the latest date on the page, and at least a year ahead.
    const table = page.getByRole('table', { name: 'Billing rates' });
    const open = table
      .getByRole('row')
      .filter({ hasText: 'Anyone on the project' })
      .filter({ has: page.getByRole('button', { name: 'End rate', exact: true }) });
    if ((await open.count()) > 0) {
      // It starts in the future, so it ends on its own start day (the end date is inclusive).
      const from = (await open.first().getByRole('cell').nth(3).innerText()).trim().split('-');
      await open.first().getByRole('button', { name: 'End rate', exact: true }).click();
      const confirm = page.getByRole('dialog', { name: 'End this rate?' });
      await typeDate(confirm.getByRole('group', { name: 'To', exact: true }), from);
      await confirm.getByLabel('Reason', { exact: true }).fill('Browser check rerun');
      await confirm.getByRole('button', { name: 'End rate', exact: true }).click();
      await expect(confirm).toBeHidden();
    }
    const shown = (await page.locator('main').innerText()).match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    const start = new Date();
    start.setUTCFullYear(start.getUTCFullYear() + 1);
    for (const date of shown) {
      const next = new Date(`${date}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      if (next > start) start.setTime(next.getTime());
    }
    const [year, month, day] = start.toISOString().slice(0, 10).split('-');

    await page.getByRole('button', { name: 'Add rate', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add rate' });
    const person = dialog.getByRole('combobox', { name: 'Person or role' });
    await expect(person).toHaveAttribute('placeholder', 'Anyone on the project');
    await expect(person).toHaveValue('');
    await dialog.getByLabel('Hourly rate', { exact: true }).fill('1500');
    await typeDate(dialog.getByRole('group', { name: 'From', exact: true }), [year!, month!, day!]);
    await dialog.getByRole('button', { name: 'Add rate', exact: true }).click();
    await expect(dialog).toBeHidden();

    const row = table
      .getByRole('row')
      .filter({ hasText: 'Anyone on the project' })
      .filter({ hasText: `${year}-${month}-${day}` });
    await expect(row).toContainText('1,500.00');

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await capture(page, `c22-billing-rates-${shortSha()}`);
      await fits(page);
    }
  } finally {
    await context.close();
  }
});
