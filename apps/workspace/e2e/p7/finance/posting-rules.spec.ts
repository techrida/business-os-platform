import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('finance edits VAT posting, previews an invoice and submits the rules', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/settings/posting-rules');
    await expect(page.getByRole('heading', { level: 1, name: 'Posting rules' })).toBeVisible();

    const editor = page.getByRole('table', { name: 'Edit the rules of this kind of document' });
    if (!(await editor.isVisible())) {
      const fromTemplate = page.getByRole('button', {
        name: 'Create from default rules',
        exact: true,
      });
      if (await fromTemplate.isVisible()) {
        await fromTemplate.click();
      } else {
        const editButton = page.getByRole('button', { name: 'Edit draft', exact: true });
        const editLink = page.getByRole('link', { name: 'Edit draft', exact: true });
        if (await editButton.isVisible()) await editButton.click();
        else await editLink.click();
      }
    }
    await expect(editor).toBeVisible();
    await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
    const draftRow = page
      .getByRole('table', { name: 'Rule sets' })
      .getByRole('row')
      .filter({ hasText: 'Draft' })
      .first();
    const draftHref = await draftRow.getByRole('link').getAttribute('href');
    if (!draftHref) throw new Error('The draft row must link to its rule set');
    const setId = new URL(draftHref, app).searchParams.get('set');
    if (!setId) throw new Error('The draft row link must include its set id');

    await chooseOption(selectByLabel(page, 'Kind of document'), 'invoice_issued');
    await expect(page).toHaveURL((url) => url.searchParams.get('event') === 'invoice_issued');

    const vatLine = editor
      .getByRole('row')
      .filter({
        has: page
          .locator('button[aria-label="Part"]')
          .filter({ hasText: 'Output VAT of the document' }),
      })
      .filter({
        has: page.locator('button[aria-label="Side"]').filter({ hasText: 'Credit' }),
      });
    await chooseOption(vatLine.locator('button[aria-label="Account from"]'), 'role');
    await chooseOption(vatLine.locator('button[aria-label="Role"]'), 'vat_settlement');
    await page.getByRole('button', { name: 'Save rules', exact: true }).click();
    await expect(page.getByRole('status').getByText('Rules saved', { exact: true })).toBeVisible();

    const stored = page.getByRole('table', { name: 'Stored documents' });
    const firstPreview = stored.getByRole('link', { name: 'Preview', exact: true }).first();
    await firstPreview.click();
    const journal = page.getByRole('table', { name: 'Journal preview' });
    const cannotPost = page.getByRole('status').filter({ hasText: 'This document would not post' });
    await expect(journal.or(cannotPost)).toBeVisible();
    await captureBoth(page, 'f34-posting-rules');

    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /^Submit set / });
    await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
    const setRow = page
      .getByRole('table', { name: 'Rule sets' })
      .locator(`a[href="/settings/posting-rules?set=${setId}"]`)
      .locator('xpath=ancestor::tr');
    await expect(
      setRow
        .getByText('Active', { exact: true })
        .or(setRow.getByText('Waiting for approval', { exact: true })),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    await sales.page.goto('/settings/posting-rules');
    await expect(sales.page).not.toHaveURL(/\/settings\/posting-rules/);
  } finally {
    await sales.context.close();
  }
});
