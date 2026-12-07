import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

function shortSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
}

test('E1 finance bills approved time from a T&M order', async ({ browser, baseURL }) => {
  test.skip(
    !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires the compiled QA stack',
  );
  const id = process.env.BOS_E2E_C23_ORDER_ID;
  expect(id, 'C23 T&M fixture id from export-ids.sh').toBeTruthy();
  test.setTimeout(120_000);
  const { page, context } = await signInAs(browser, baseURL!, 'finance');
  try {
    await page.goto(`/sales-orders/${id}`);
    await page.getByRole('button', { name: 'Bill time', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Bill time' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(2);
    const submit = dialog.getByRole('button', { name: 'Create draft invoice' });
    await expect(submit).toBeEnabled();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await capture(page, `c23-bill-time-${shortSha()}`);
      await fits(page);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await submit.click();
    await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
  } finally {
    await context.close();
  }
});
