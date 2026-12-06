// Settings > People > Calendar and holidays against the real stack (P7 unit H09, browser check E1): the Founder adds
// a holiday to BS 2089 by its BS date and publishes the year; the page fits a 390 px phone; Sales, who reads the
// calendar but cannot manage it, cannot open the page. BS 2089 is used by no other spec, the name is random and a
// random Baisakh day keeps reruns apart; the holiday is deleted at the end so the stack stays clean.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const randomLetters = (count: number) =>
  Array.from({ length: count }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');

test('enter and publish a BS year', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const name = `E2E Holiday ${randomLetters(6)}`;
  const day = String(1 + Math.floor(Math.random() * 28));
  const founder = await signInAs(browser, app, 'founder');
  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = founder;
    await page.goto('/settings/people/calendar?year=2089');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Calendar and holidays' }),
    ).toBeVisible();

    const form = page.getByRole('form', { name: 'Add a holiday' });
    await form.getByLabel('Name', { exact: true }).fill(name);
    await chooseOption(selectByLabel(form, 'BS month'), { label: 'Baisakh' });
    await form.getByLabel('BS day', { exact: true }).fill(day);
    await form.getByRole('button', { name: 'Add holiday' }).click();
    const table = page.getByRole('table', { name: 'Holidays in 2089' });
    await expect(table.getByRole('row').filter({ hasText: name })).toBeVisible();

    await page.getByRole('button', { name: 'Publish year' }).click();
    await page
      .getByRole('alertdialog')
      .or(page.getByRole('dialog'))
      .getByRole('button', { name: 'Publish' })
      .click();
    await expect(page.getByText('Published', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Revision \d+$/)).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);

    await page.getByRole('button', { name: `Delete ${name}` }).click();
    await page
      .getByRole('alertdialog')
      .or(page.getByRole('dialog'))
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(table.getByRole('row').filter({ hasText: name })).toHaveCount(0);

    await sales.page.goto('/settings/people/calendar?year=2089');
    await expect(
      sales.page.getByRole('heading', { level: 1, name: 'Calendar and holidays' }),
    ).toHaveCount(0);
  } finally {
    await founder.context.close();
    await sales.context.close();
  }
});
