import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';

test('Max Profit signs in to Sideline Ventures and sees only its own customers', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const max = await signInAs(browser, appBase, 'founder2');
    opened.push(max);
    await max.page.goto('/customers');
    expect(new URL(max.page.url()).pathname.startsWith('/auth')).toBe(false);
    await expect(max.page.getByText('Dev Customers Co', { exact: true })).toBeVisible();
    await expect(max.page.getByText('Dev Customer Co', { exact: true })).toHaveCount(0);
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    await founder.page.goto('/customers');
    await expect(founder.page.getByText('Dev Customer Co', { exact: true })).toBeVisible();
    await expect(founder.page.getByText('Dev Customers Co', { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
