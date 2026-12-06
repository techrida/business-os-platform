// C22: a project's billing rates. The Founder (finance and management hold project.billing_rates.manage) adds an
// anyone-on-the-project rate starting a year ahead, so reruns do not overlap an earlier run's open rate, and sees it
// listed. Screens at 1280 and 390 go to BOS_E2E_P5_EVIDENCE_DIR.
import { execFileSync } from 'node:child_process';

import { expect, test } from '@playwright/test';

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

    const start = new Date();
    start.setUTCFullYear(start.getUTCFullYear() + 1);
    start.setUTCDate(start.getUTCDate() + Math.floor(Math.random() * 300));
    const [year, month, day] = start.toISOString().slice(0, 10).split('-');

    await page.getByRole('button', { name: 'Add rate', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add rate' });
    await expect(dialog.getByText('Anyone on the project')).toBeVisible();
    await dialog.getByLabel('Hourly rate', { exact: true }).fill('1500');
    const from = dialog.getByRole('group', { name: 'From', exact: true });
    for (const [segment, digits] of [
      ['year', year!],
      ['month', month!],
      ['day', day!],
    ] as const) {
      await from.locator(`[data-type="${segment}"]`).pressSequentially(digits);
    }
    await dialog.getByRole('button', { name: 'Add rate', exact: true }).click();
    await expect(dialog).toBeHidden();

    const row = page
      .getByRole('table', { name: 'Billing rates' })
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
