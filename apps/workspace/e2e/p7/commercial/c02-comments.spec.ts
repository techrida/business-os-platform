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
    await box.pressSequentially('Please check @');
    await panel.getByRole('combobox', { name: 'Mention someone' }).waitFor();
    await page.getByRole('option', { name: /Dev Management/ }).click();
    await panel.locator('input[type="file"]').setInputFiles({
      name: 'c02-note.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('C02 comment attachment'),
    });
    await expect(panel.getByText('c02-note.pdf')).toBeVisible();
    await panel.getByRole('button', { name: 'Add comment', exact: true }).click();
    await expect(panel.getByText('Please check @Dev Management').first()).toBeVisible();

    const item = panel
      .getByRole('listitem')
      .filter({ hasText: 'Please check @Dev Management' })
      .last();
    await item.getByRole('button', { name: 'Edit', exact: true }).click();
    // In edit mode the old comment text is the textarea value, not list-item text.
    await panel
      .locator('ol > li')
      .getByRole('textbox', { name: 'Comment' })
      .fill('Please check this @Dev Management');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      panel.getByRole('listitem').filter({ hasText: 'Please check this @Dev Management' }).last(),
    ).toContainText('edited');

    const other = management.page;
    await other.goto('/');
    await other.getByRole('button', { name: /^Notifications/ }).click();
    await expect(other.getByRole('region', { name: 'Notifications panel' })).toContainText(
      'Dev Founder mentioned you on',
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await founder.context.close();
    await management.context.close();
  }
});
