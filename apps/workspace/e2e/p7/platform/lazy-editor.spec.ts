// X-C24: the rich text editor arrives as its own chunk (the field shows its text until then), the font is preloaded
// and fetched once, and the old /admin links are config redirects that keep their query string.
import { expect, test, type Response } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('a terms field shows its text at once and becomes editable, and the font loads once', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  // The new-quotation page shows the quote builder (and its terms field) only for an opportunity; without one it is an
  // empty state. `another=1` starts a fresh quotation instead of resuming a draft left on it.
  const opportunityId = process.env['E2E_OPPORTUNITY_ID'];
  if (!opportunityId) {
    throw new Error(
      'Set E2E_OPPORTUNITY_ID to a seeded opportunity id (.github/qa/export-ids.sh).',
    );
  }
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'sales');
  try {
    await test.step('a phone-width window', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
    });

    const fonts: Response[] = [];
    await test.step('open the new quotation, recording every font response', async () => {
      page.on('response', (response) => {
        if (new URL(response.url()).pathname.endsWith('.woff2')) fonts.push(response);
      });
      await page.goto(`/quotations/new?opportunityId=${opportunityId}&another=1`);
      await page.waitForLoadState('load');
    });

    await test.step('the terms box takes typing', async () => {
      const box = page.getByRole('textbox', { name: 'Terms and conditions' });
      await expect(box).toBeVisible();
      await box.click();
      await page.keyboard.type('Net 30 days');
      await expect(box).toContainText('Net 30 days');
      await capture(page, 'x-c24-terms-editor');
    });

    await test.step('the page fits the phone width', async () => {
      await fits(page);
    });

    await test.step('the font downloads once, from the preloaded URL', async () => {
      const outfit = fonts.filter((r) => r.url().includes('outfit-latin-wght-normal'));
      expect(outfit.map((r) => r.url())).toHaveLength(1);
      const href = await page
        .locator('link[rel="preload"][as="font"]')
        .evaluate((link: HTMLLinkElement) => link.href);
      expect(outfit[0]?.url()).toBe(href);
    });
  } finally {
    await context.close();
  }
});

test('an old admin link keeps its filters', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    await page.goto('/admin/users?status=active');
    await expect(page).toHaveURL((url) => url.pathname === '/settings/users');
    expect(new URL(page.url()).search).toBe('?status=active');
  } finally {
    await context.close();
  }
});
