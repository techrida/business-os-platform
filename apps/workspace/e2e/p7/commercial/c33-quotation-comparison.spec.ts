import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl } from '../../helpers/fixture-flow';
import { fits } from '../../helpers/p5-project';
import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel, selectedValue } from '../../helpers/select';

const appOrigin = 'https://app.localhost';

interface CostedService {
  code: string;
  name: string;
  label: string;
}

function opportunityId(): string {
  const id = process.env['E2E_OPPORTUNITY_ID'];
  if (!id) throw new Error('E2E_OPPORTUNITY_ID is not set; run .github/qa/export-ids.sh first.');
  return id;
}

async function setDate(page: Page, label: string, value: string): Promise<void> {
  const group = page.getByRole('group', { name: label, exact: true });
  const [year, month, day] = value.split('-');
  for (const [segment, digits] of [
    ['year', year],
    ['month', month],
    ['day', day],
  ] as const) {
    await group.locator(`[data-type="${segment}"]`).pressSequentially(digits!);
  }
}

async function makeCostedService(browser: Browser, base: string): Promise<CostedService> {
  const finance = await signInAs(browser, base, 'finance');
  try {
    const { page } = finance;
    const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
    const code = `C33-${suffix}`;
    const name = `C33 comparison service ${suffix}`;

    await page.goto('/inventory/items');
    await page.getByRole('link', { name: 'New item', exact: true }).click();
    await page.getByLabel('Code', { exact: true }).fill(code);
    await page.getByLabel('Name', { exact: true }).fill(name);
    await chooseOption(selectByLabel(page, 'Type'), { label: 'Service' });
    const unit = selectByLabel(page, 'Unit');
    const unitOption = page.getByRole('option').filter({ hasText: /^lot$/ }).first();
    await unit.click();
    await expect(unitOption).toBeVisible();
    await unitOption.click();
    await page.getByLabel('Standard cost', { exact: true }).fill('800');
    await page.getByRole('button', { name: 'Save item', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: `${code} ${name}` })).toBeVisible();

    await page.getByRole('button', { name: 'Add price', exact: true }).click();
    const price = page.getByRole('dialog', { name: 'Add price' });
    await price.getByLabel('Price', { exact: true }).fill('2000');
    await price.getByRole('button', { name: 'Save price', exact: true }).click();
    await expect(price).toBeHidden();
    return { code, name, label: `${code} ${name}` };
  } finally {
    await finance.context.close();
  }
}

async function addCostedLine(page: Page, item: CostedService, rate?: string): Promise<void> {
  await page.getByRole('button', { name: 'Add line', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add line', exact: true });
  const itemPicker = dialog.getByRole('combobox', { name: /^Item/ });
  await itemPicker.fill(item.code);
  await page.getByRole('option').filter({ hasText: item.label }).first().click();
  // The catalogue lookup populates the line asynchronously, including its cost.
  await expect(dialog.getByRole('combobox', { name: 'Title', exact: true })).toHaveValue(item.name);
  const price = dialog.getByRole('textbox', { name: 'Rate (NPR)', exact: true });
  await expect(price).toHaveValue(/^2,?000\.00$/);
  if (rate !== undefined) await price.fill(rate);
  await dialog.getByRole('spinbutton', { name: 'Quantity', exact: true }).fill('1');
  await chooseOption(selectByLabel(dialog, 'Tax code'), { index: 0 });
  await dialog.getByRole('button', { name: 'Add line', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('table', { name: 'Quotation lines' })).toContainText(item.name);
}

async function quoteNumber(page: Page): Promise<string> {
  const heading = await page.getByRole('heading', { level: 1 }).innerText();
  const number = /^QT-[A-Z0-9/-]+/.exec(heading)?.[0];
  if (!number) throw new Error('The saved quotation number did not match its expected format.');
  return number;
}

async function createSubmittedCostedQuotation(
  page: Page,
  item: CostedService,
  opportunity: string,
): Promise<{ id: string; number: string }> {
  await page.goto(`/quotations/new?opportunityId=${encodeURIComponent(opportunity)}&another=1`);
  await expect(page.getByRole('heading', { name: 'New quotation', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: 'Services', exact: true }).check();
  await addCostedLine(page, item);
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}\/edit\?saved=1$/);
  const id = idFromUrl(page);
  const number = await quoteNumber(page);

  await page.getByRole('button', { name: 'Add milestone', exact: true }).click();
  await page.getByLabel('Milestone 1', { exact: true }).fill('Advance');
  await page.getByRole('spinbutton', { name: 'Percent (%)', exact: true }).fill('100');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
  const route = page.getByRole('list', { name: 'Approval steps' });
  await expect(route.getByText('Any accountant', { exact: true })).toBeVisible();
  await expect(route.getByText('Any finance approver', { exact: true })).toBeVisible();
  await expect(route.getByText('Any manager', { exact: true })).toHaveCount(0);
  await expect(route.getByText('Any founder', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
  const submit = page.getByRole('dialog', { name: 'Submit this quotation for approval?' });
  await submit.getByRole('button', { name: 'Submit quotation', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/quotations/${id}/edit\\?submitted=1$`));
  await expect(page.getByText('Approval pending', { exact: true })).toBeVisible();
  return { id, number };
}

async function createSingleRevisionDraft(
  page: Page,
  item: CostedService,
  opportunity: string,
): Promise<string> {
  await page.goto(`/quotations/new?opportunityId=${encodeURIComponent(opportunity)}&another=1`);
  await expect(page.getByRole('heading', { name: 'New quotation', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: 'Services', exact: true }).check();
  await addCostedLine(page, item);
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}\/edit\?saved=1$/);
  return idFromUrl(page);
}

async function expectTableScrolls(page: Page, name: RegExp): Promise<void> {
  const region = page.getByRole('region', { name });
  await expect(region).toBeVisible();
  expect(await region.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
}

test('C33: quotation revision comparison follows changed values and live cost visibility', async ({
  browser,
  baseURL,
}) => {
  const opportunity = opportunityId();
  test.setTimeout(360_000);
  const base = baseURL ?? appOrigin;
  const item = await makeCostedService(browser, base);
  const sales = await signInAs(browser, base, 'sales');
  const accountant = await signInAs(browser, base, 'accountant');
  const finance = await signInAs(browser, base, 'finance');
  const opshead = await signInAs(browser, base, 'opshead');

  try {
    const quotation = await createSubmittedCostedQuotation(sales.page, item, opportunity);

    await approveInboxRequest(accountant.page, quotation.number, 'C33 QA: checked');
    await approveInboxRequest(finance.page, quotation.number, 'C33 QA: approved');

    await sales.page.goto(`/quotations/${quotation.id}`);
    await expect(sales.page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await sales.page.getByRole('button', { name: 'Revise', exact: true }).click();
    const revise = sales.page.getByRole('dialog', { name: /^Revise / });
    await revise
      .getByLabel('Why are you revising it?', { exact: true })
      .fill('C33 QA: quantity and terms changed.');
    await revise.getByRole('button', { name: 'Start revision', exact: true }).click();
    await expect(sales.page).toHaveURL(new RegExp(`/quotations/${quotation.id}/edit$`));

    const line = sales.page.getByRole('button', { name: /^Edit line 1:/ });
    await line.click();
    const edit = sales.page.getByRole('dialog', { name: 'Edit line', exact: true });
    await edit.getByRole('spinbutton', { name: 'Quantity', exact: true }).fill('2');
    await edit.getByRole('button', { name: 'Save line', exact: true }).click();

    // A free-text line would clear the aggregate cost and margin. Change the rate so
    // both cost and margin change and the second line has a visible unit cost.
    await addCostedLine(sales.page, item, '2500');

    await setDate(sales.page, 'Valid until', '2030-06-15');
    await sales.page.getByLabel('Percent (%)', { exact: true }).fill('60');
    await sales.page.getByRole('button', { name: 'Add milestone', exact: true }).click();
    await sales.page.getByLabel('Milestone 2', { exact: true }).fill('Delivery');
    await sales.page.getByLabel('Percent (%)', { exact: true }).nth(1).fill('40');
    await sales.page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(sales.page.getByText('All changes saved', { exact: true })).toBeVisible();

    await sales.page.setViewportSize({ width: 1280, height: 844 });
    await sales.page.goto(`/quotations/${quotation.id}`);
    await sales.page.getByRole('link', { name: 'Compare revisions', exact: true }).click();
    await expect(
      sales.page.getByRole('heading', { name: 'Compare revisions', level: 1 }),
    ).toBeVisible();
    const lines = sales.page.getByRole('table', { name: 'Lines: Rev 1 compared with Rev 2' });
    await expect(lines.getByRole('row', { name: /Line 1/ })).toContainText('Changed');
    const quantity = lines.getByRole('row', { name: /Quantity.*Changed/ });
    await expect(quantity).toContainText('1.0000');
    await expect(quantity).toContainText('2.0000');
    await expect(lines.getByRole('row', { name: /Line total.*Changed/ })).toContainText('Changed');
    await expect(lines.getByRole('row', { name: /Line 2/ })).toContainText('Added');
    await expect(lines.getByRole('row', { name: /Unit cost/ })).toContainText('Added');
    const totals = sales.page.getByRole('table', { name: 'Totals: Rev 1 compared with Rev 2' });
    await expect(totals.getByRole('row', { name: /Subtotal/ })).toContainText('Changed');
    await expect(totals.getByRole('row', { name: /Internal cost/ })).toContainText('Changed');
    await expect(totals.getByRole('row', { name: /Margin %/ })).toBeVisible();
    await expect(
      sales.page
        .getByRole('table', { name: 'Terms: Rev 1 compared with Rev 2' })
        .getByRole('row', { name: /Valid until/ }),
    ).toContainText('2030-06-15');
    const schedule = sales.page.getByRole('table', {
      name: 'Payment schedule: Rev 1 compared with Rev 2',
    });
    await expect(schedule.getByRole('row', { name: /Milestone 1/ })).toContainText('Advance: 60%');
    await expect(schedule.getByRole('row', { name: /Milestone 1/ })).toContainText('Changed');
    await expect(schedule.getByRole('row', { name: /Milestone 2/ })).toContainText('Delivery: 40%');
    await expect(schedule.getByRole('row', { name: /Milestone 2/ })).toContainText('Added');
    await fits(sales.page);

    await chooseOption(selectByLabel(sales.page, 'From revision'), { label: /^Rev 2$/ });
    await chooseOption(selectByLabel(sales.page, 'To revision'), { label: /^Rev 2$/ });
    await sales.page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(totals).toBeVisible();
    await expect(selectByLabel(sales.page, 'From revision')).toContainText('Rev 1');
    await expect(selectByLabel(sales.page, 'To revision')).toContainText('Rev 2');
    const fromRevision = await selectedValue(selectByLabel(sales.page, 'From revision'));
    const toRevision = await selectedValue(selectByLabel(sales.page, 'To revision'));
    expect(fromRevision).not.toBe('');
    expect(toRevision).not.toBe(fromRevision);

    await sales.page.setViewportSize({ width: 390, height: 844 });
    await fits(sales.page);
    await expectTableScrolls(sales.page, /^Totals: Rev 1 compared with Rev 2/);

    await opshead.page.setViewportSize({ width: 1280, height: 844 });
    await opshead.page.goto(`/quotations/${quotation.id}/compare`);
    await expect(
      opshead.page.getByRole('heading', { name: 'Compare revisions', level: 1 }),
    ).toBeVisible();
    await expect(
      opshead.page.getByRole('table', { name: 'Lines: Rev 1 compared with Rev 2' }),
    ).toContainText('Quantity');
    await expect(opshead.page.getByRole('row', { name: /Subtotal/ })).toBeVisible();
    await expect(
      opshead.page
        .getByRole('table', { name: 'Terms: Rev 1 compared with Rev 2' })
        .getByRole('row', { name: /Valid until/ }),
    ).toContainText('2030-06-15');
    await expect(opshead.page.getByText('Unit cost', { exact: true })).toHaveCount(0);
    await expect(opshead.page.getByText('Internal cost', { exact: true })).toHaveCount(0);
    await expect(opshead.page.getByText('Margin %', { exact: true })).toHaveCount(0);
    await fits(opshead.page);
    await opshead.page.setViewportSize({ width: 390, height: 844 });
    await fits(opshead.page);
    await expectTableScrolls(opshead.page, /^Totals: Rev 1 compared with Rev 2/);

    await sales.page.setViewportSize({ width: 1280, height: 844 });
    const singleRevisionId = await createSingleRevisionDraft(sales.page, item, opportunity);
    await sales.page.goto(`/quotations/${singleRevisionId}`);
    await expect(
      sales.page.getByRole('link', { name: 'Compare revisions', exact: true }),
    ).toHaveCount(0);
    await sales.page.setViewportSize({ width: 390, height: 844 });
    await fits(sales.page);
    await sales.page.goto(`/quotations/${singleRevisionId}/compare`);
    await expect(
      sales.page.getByText(
        'This quotation has only one revision, so there is nothing to compare.',
        { exact: true },
      ),
    ).toBeVisible();
    await fits(sales.page);
  } finally {
    await Promise.all(
      [sales, accountant, finance, opshead].map((session) => session.context.close()),
    );
  }
});
