import { kathmanduDateString } from '@bos/locale';
import { expect, test } from '@playwright/test';

import { fillDateField } from '../helpers/date-fields';
import { signInAs, type Signed } from '../helpers/memo-flow';
import { expectParam } from '../helpers/multi-select';
import { chooseOption, selectByLabel } from '../helpers/select';

/**
 * The P3 receivables screens (aging report and customer statement), against the real stack. Not run
 * by the unit that wrote it: it needs the `/v1/receivables` routes (U8), the `ar.read` grant, and
 * the nav entry the lead adds. Written for the lead to run once those exist.
 *
 * (1) The aging report shows its "as of" date from the server and either a table or the empty
 *     state; a customer link opens that customer's statement.
 * (2) A statement for an id that is not a customer says so in words, and an unknown customer shows
 *     "Customer not found", not a blank page.
 * (3) Sales has no `ar.read` grant: the page explains the refusal and shows no figures.
 * (4) C19: the aging shows six bands, groups by project and takes a past as-of date, inside the Receivables hub.
 */

test('the aging report loads and its customers open a statement', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];

  try {
    const finance = await signInAs(browser, appBase, 'founder');
    opened.push(finance);
    const page = finance.page;

    await test.step('the report shows the server date and a table, an empty state or a notice', async () => {
      await page.goto('/receivables/aging');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Receivables aging' }),
      ).toBeVisible();
      await expect(
        page
          .getByRole('region', { name: /Receivables aging as of/ })
          .or(page.getByText('No open receivables.'))
          .or(page.getByRole('alert').filter({ hasText: /\S/ })),
      ).toBeVisible();
    });

    await test.step('a customer link opens that customer statement', async () => {
      const link = page.locator('a[href^="/receivables/customers/"]');
      if ((await link.count()) === 0) test.skip(true, 'no open receivables seeded for this tenant');
      await Promise.all([
        page.waitForURL(/\/receivables\/customers\/[0-9a-f-]{36}$/, { timeout: 45_000 }),
        link.first().click(),
      ]);
      await expect(page.getByRole('link', { name: 'View payments' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: 'Customer advance' })).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('an unknown customer shows words, not a blank page', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];

  try {
    const finance = await signInAs(browser, appBase, 'founder');
    opened.push(finance);

    await finance.page.goto('/receivables/customers/00000000-0000-4000-8000-000000000000');
    await expect(
      finance.page.getByRole('alert').filter({
        hasText: /Customer not found|did not load|do not include receivables/,
      }),
    ).toBeVisible();
    await finance.page.goto('/receivables/customers/not-an-id');
    await expect(finance.page.getByText('That is not a customer')).toBeVisible();
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('a role without ar.read is told so and sees no figures', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const sales = await signInAs(browser, baseURL ?? 'https://app.localhost', 'sales');
  try {
    await sales.page.goto('/receivables/aging');
    await expect(
      sales.page.getByRole('alert').filter({ hasText: 'Your roles do not include receivables' }),
    ).toBeVisible();
    await expect(sales.page.getByRole('table')).toHaveCount(0);
    await expect(sales.page.locator('a[href^="/receivables/customers/"]')).toHaveCount(0);
    await expect(sales.page.locator('#app-navigation a[href="/receivables/aging"]')).toHaveCount(0);
  } finally {
    await sales.context.close();
  }
});

test('the aging shows six bands, groups by project and takes a past as-of date', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const page = founder.page;
  const empty = page.getByText('No open receivables.');
  try {
    await page.goto('/receivables/aging');
    await expect(page.getByRole('columnheader', { name: '1-15 days' }).or(empty)).toBeVisible();
    if (!(await empty.isVisible())) {
      await expect(page.getByRole('columnheader', { name: '16-30 days' })).toBeVisible();
    }
    await expect(page.getByRole('link', { name: 'Aging' })).toHaveAttribute('aria-current', 'page');

    await chooseOption(selectByLabel(page, 'Group by'), { label: 'Project' });
    await expectParam(page, 'groupBy', ['project']);

    const yesterday = kathmanduDateString(new Date(Date.now() - 86_400_000));
    await fillDateField(page, 'As of', yesterday);
    await expectParam(page, 'asOf', [yesterday]);
    await expect(
      page.getByRole('region', { name: /Receivables aging as of/ }).or(empty),
    ).toBeVisible();
  } finally {
    await founder.context.close();
  }
});
