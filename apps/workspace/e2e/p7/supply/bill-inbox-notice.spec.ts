// Payables leftovers against the real stack (unit S10): the accountant's bill inbox carries no hidden-bill notice
// (their reach is `all`; a narrowed reach is proven by the API integration and page tests, since no QA persona has
// one and a spec must not change a shared role's grants), the verification list says how many cases there are, and
// the purchase VAT register is refused to a role without its grant.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const HIDDEN_BILL_NOTICE = 'A vendor bill has arrived. Your roles do not include opening it.';

test('the accountant opens the bill inbox and sees no hidden-bill notice', async ({
  browser,
  baseURL,
}) => {
  const appBase = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, appBase, 'accountant');
  try {
    await page.goto('/payables/inbox');
    await expect(page.getByRole('heading', { level: 1, name: 'Bill inbox' })).toBeVisible();
    // The inbox loaded (a count line or the empty state), so the missing notice is not an error page's silence.
    await expect(
      page.getByText(
        /^(\d[\d,]* submissions?|Showing \d[\d,]* of \d[\d,]* submissions?|The inbox is empty\.)$/,
      ),
    ).toBeVisible();
    await expect(page.getByText(HIDDEN_BILL_NOTICE)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the verification list shows how many cases there are', async ({ browser, baseURL }) => {
  const appBase = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, appBase, 'founder');
  try {
    await page.goto('/verification');
    const count = page.getByText(
      /^(\d[\d,]* cases?|Showing \d[\d,]* of \d[\d,]* cases?|No cases found)$/,
    );
    await expect(count).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(count).toBeVisible();
    await fits(page);
    await captureBoth(page, 's10-verification-count');
  } finally {
    await context.close();
  }
});

test('the purchase VAT register is refused to a role without its grant', async ({
  browser,
  baseURL,
}) => {
  const appBase = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, appBase, 'procurement');
  try {
    await page.goto('/payables/vat-register');
    await expect(
      page.getByText('Your roles do not include the purchase VAT register.'),
    ).toBeVisible();
    await expect(page.locator('table')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
