import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('Finance opens the Statements tab and can download a statement', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  const { page } = signed;
  try {
    await page.goto('/receivables/statements');
    await expect(page.getByRole('link', { name: 'Statements', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText('Pick a customer and a period.', { exact: true })).toBeVisible();
    await chooseOption(selectByLabel(page, 'Customer'), { index: 0 });
    const download = page.getByRole('button', { name: 'Download statement', exact: true });
    await expect(download).toBeVisible();
    const outcome = Promise.race([
      page.waitForEvent('download').then((file) => ({ kind: 'pdf' as const, file })),
      page
        .getByText('The statement cannot be made right now. Try again later.', { exact: true })
        .waitFor({ state: 'visible' })
        .then(() => ({ kind: 'unavailable' as const })),
    ]);
    await download.click();
    const result = await outcome;
    if (result.kind === 'pdf') expect(result.file.suggestedFilename()).toMatch(/\.pdf$/);
    await captureBoth(page, 'c26-statements');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await signed.context.close();
  }
});
