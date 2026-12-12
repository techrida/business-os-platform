// C26: Finance opens Receivables > Statements, chooses a customer and downloads that customer's statement PDF. The
// stack's renderer decides which success branch is checked: with Gotenberg a PDF is saved, without one the route
// answers 503 and the form shows its message. Both are accepted (AC-1, AC-5).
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

    const tab = page.getByRole('link', { name: 'Statements', exact: true });
    await expect(tab).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('Pick a customer and a period.')).toBeVisible();

    await chooseOption(selectByLabel(page, 'Customer'), { index: 0 });
    const button = page.getByRole('button', { name: 'Download statement' });
    await expect(button).toBeVisible();

    const download = page.waitForEvent('download', { timeout: 25_000 }).catch(() => null);
    await button.click();
    const saved = await download;
    if (saved !== null) {
      expect(await saved.failure()).toBeNull();
      expect(saved.suggestedFilename()).toMatch(
        /^statement-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.pdf$/,
      );
    } else {
      await expect(
        page.getByText('The statement cannot be made right now. Try again later.'),
      ).toBeVisible();
    }

    await captureBoth(page, 'c26-statement');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await signed.context.close();
  }
});
