// X-W02: a saved workflow rule opens in the rule builder as fact rows, and a condition added there saves as a draft.
// Drafts change no route; this spec never publishes.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('workflow builder: a saved rule opens as fact rows and saves a new condition', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  try {
    await page.goto('/settings/workflows');
    const card = page.locator('article', {
      has: page.getByRole('heading', { level: 3, name: 'Purchase request approval' }),
    });
    await page.locator('summary', { hasText: 'Purchase request approval' }).first().click();
    await card.getByText('Edit as a new draft').click();
    const rule = card.getByRole('group', { name: 'Rule 1' });
    // The Select trigger is a button; its hidden native option also holds the text (trap 10).
    await expect(rule.locator('button', { hasText: 'Emergency purchase' })).toBeVisible();

    await captureBoth(page, 'x-w02-builder');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });

    await rule.getByRole('button', { name: 'Add condition' }).click();
    // getByLabel matches substrings, and the fact picker's label 'Estimated amount (NPR)' holds 'amount'.
    await rule.getByRole('textbox', { name: 'Amount', exact: true }).fill('500000');
    await card.getByRole('button', { name: /^Save as draft version \d+$/ }).click();
    await expect(card.getByText(/^Saved as draft version \d+\./)).toBeVisible();

    await page.reload();
    await page.locator('summary', { hasText: 'Purchase request approval' }).first().click();
    await card.getByText('View spec').first().click();
    await expect(card.getByText('(isEmergency = true and amountNpr > 500000)')).toBeVisible();
  } finally {
    await founder.context.close();
  }
});
