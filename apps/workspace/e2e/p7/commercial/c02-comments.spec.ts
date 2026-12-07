// C02: a comment on a lead with a mention and a file reaches the mentioned colleague as a notification. The spec
// adds a comment to the first lead and leaves it there (comments are never deleted, only marked removed).
import { expect, test } from '@playwright/test';

import { minimalPdf } from '../../helpers/pdf-fixture';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('a comment with a mention and a file reaches the mentioned colleague', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const origin = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, origin, 'founder');
  const management = await signInAs(browser, origin, 'management');
  try {
    const { page } = founder;
    await page.goto('/leads');
    const lead = page
      .getByRole('main')
      .locator('a[href^="/leads/"]:not([href="/leads/new"])')
      .first();
    await expect(lead).toBeVisible();
    await lead.click();
    await page.waitForURL(/\/leads\/[0-9a-f-]{36}/);

    const panel = page.getByRole('region', { name: 'Comments' });
    await expect(panel).toBeVisible();
    const box = panel.getByRole('textbox', { name: 'Comment' });
    const stamp = Date.now();
    const body = `Please check ${stamp} @Dev Management`;
    await box.pressSequentially(`Please check ${stamp} @`);
    await panel.getByRole('combobox', { name: 'Mention someone' }).waitFor();
    await page.getByRole('option', { name: 'Dev Management General', exact: true }).click();
    const filename = `c02-note-${stamp}.pdf`;
    await panel.locator('input[type="file"]').setInputFiles({
      name: filename,
      mimeType: 'application/pdf',
      buffer: minimalPdf('C02 comment attachment'),
    });
    await expect(panel.getByRole('button', { name: `Remove ${filename}` })).toBeVisible();
    await panel.getByRole('button', { name: 'Add comment', exact: true }).click();
    const item = panel.locator('ol > li').filter({ has: page.getByText(body, { exact: true }) });
    await expect(item).toBeVisible();
    // Only clean uploads appear on a saved comment; reload while the scanner works.
    await expect(async () => {
      await page.reload();
      await expect(item.getByRole('link', { name: `Download ${filename}` })).toBeVisible({
        timeout: 3_000,
      });
    }).toPass({ timeout: 90_000 });
    await item.getByRole('button', { name: 'Edit', exact: true }).click();
    // In edit mode the old comment text is the textarea value, not list-item text.
    const edited = `Please check this ${stamp} @Dev Management`;
    await panel.locator('ol > li').getByRole('textbox', { name: 'Comment' }).fill(edited);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      panel.locator('ol > li').filter({ has: page.getByText(edited, { exact: true }) }),
    ).toContainText('edited');

    const other = management.page;
    await other.goto('/');
    await other.getByRole('button', { name: /^Notifications/ }).click();
    const notice = other
      .getByRole('region', { name: 'Notifications panel' })
      .getByRole('listitem')
      .filter({ hasText: `Please check ${stamp}` });
    await expect(notice).toContainText('Dev Founder mentioned you on');

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await founder.context.close();
    await management.context.close();
  }
});
