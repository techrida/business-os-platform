// C09 (US-126) against the real stack: ticking "Non-standard terms" on an NPR 50,000 quotation adds the Management
// step, with the rule's reason shown in the route preview, and the quotation submits on that route. At phone width
// the box and its note fit without horizontal scroll.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

/** Set by .github/qa/export-ids.sh (`need E2E_OPPORTUNITY_ID`): the QA fixtures always seed it. */
function opportunityId(): string {
  const id = process.env['E2E_OPPORTUNITY_ID'];
  if (!id) throw new Error('E2E_OPPORTUNITY_ID is not set; run .github/qa/export-ids.sh first.');
  return id;
}

test('ticked non-standard terms route to Management with the reason shown', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'sales');
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  const add = page.getByRole('dialog', { name: 'Add line' });
  const reason = page.getByText(/terms are non-standard/);
  const tick = page.getByRole('checkbox', { name: 'Non-standard terms' });

  await test.step('an NPR 50,000 draft needs no Management step', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/quotations/new?opportunityId=${opportunityId()}&another=1`);
    await page.getByRole('radio', { name: 'Services', exact: true }).check();
    await page.getByRole('button', { name: 'Add line', exact: true }).click();
    await add.getByLabel('Title').fill('Support retainer');
    await page.getByRole('option', { name: 'Add "Support retainer"', exact: true }).click();
    await add.getByRole('combobox', { name: 'Unit', exact: true }).fill('lot');
    await page.getByRole('option', { name: 'lot', exact: true }).click();
    await add.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
    await add.getByRole('textbox', { name: /^Rate \(/ }).fill('50000');
    await chooseOption(selectByLabel(add, 'Tax code'), { index: 0 });
    await add.getByRole('button', { name: 'Add line', exact: true }).click();
    await save.click();
    await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit/);
    await expect(page.getByRole('heading', { name: 'Approval requirements' })).toBeVisible();
    await expect(page.getByText('Any accountant', { exact: true })).toBeVisible();
    await expect(reason).toHaveCount(0);
  });

  await test.step('ticking the box with its note adds Management with the reason', async () => {
    await tick.click();
    await page
      .getByRole('textbox', { name: 'What is different' })
      .fill('Payment 60 days after delivery');
    await save.click();
    await expect(page.getByText('All changes saved')).toBeVisible();
    await expect(reason.first()).toBeVisible();
    await capture(page, 'c09-non-standard-terms');
  });

  await test.step('the box and note fit at phone width', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('textbox', { name: 'What is different' })).toBeVisible();
    await fits(page);
    await capture(page, 'c09-non-standard-terms');
  });

  await test.step('submit on the Management route', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Submit this quotation for approval?' });
    await confirm.getByRole('button', { name: /Submit/ }).click();
    await expect(confirm).toBeHidden();
    // A submitted quotation stays on its edit address, read-only, with the pending notice (as in the P2 builder spec).
    await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?submitted=1/);
    await expect(page.getByText('Approval pending', { exact: true })).toBeVisible();
  });
});
