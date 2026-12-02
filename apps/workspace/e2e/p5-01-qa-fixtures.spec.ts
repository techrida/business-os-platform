/**
 * From the repository root, in Bash with P5_STACK set and ClamAV enabled:
 * set -e
 * : "${P5_STACK:?Set P5_STACK to the local Phase 5 stack directory}"
 * source "$P5_STACK/env.sh"
 * export BOS_E2E_P5=1 BOS_E2E_P5_FIXTURES=1
 * unset BOS_E2E_P5_PROJECT_ID BOS_E2E_P5_SCAN_OFF
 * ws() { (cd apps/workspace && nice -n 10 pnpm exec playwright test --project=dev --workers=1 --max-failures=1 --reporter=list "$@"); }
 * portal() { (cd apps/portal && nice -n 10 pnpm exec playwright test --workers=1 --max-failures=1 --reporter=list "$@"); }
 * ws 'p5-0[1-6]-'
 * portal 'p5-0[7-9]-'
 * (trap '"$P5_STACK/scan-mode" clamav' EXIT; "$P5_STACK/scan-mode" off; BOS_E2E_P5_SCAN_OFF=1 portal 'p5-10-')
 * ws 'p5-11-'
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { timeAction } from './helpers/flow-timing';
import { approveInboxRequest, idFromUrl } from './helpers/fixture-flow';
import { ensureLeadOwner } from './helpers/lead-owner';
import { signInAs, type Signed } from './helpers/memo-flow';
import { captureBoth } from './helpers/p5-project';
import { handOver } from './helpers/p5-handover';
import { minimalPdf } from './helpers/pdf-fixture';
import { chooseOption, selectByName, selectByLabel } from './helpers/select';

test.describe.configure({ mode: 'serial' });

test.use({ actionTimeout: 30_000 });

const CONTACT_NAME = 'Dev Customer';
const CONTACT_EMAIL = 'customer@dev.bos.test';

async function makeOpportunity(page: Page): Promise<string> {
  const title = `QA fixture opportunity ${Date.now()}`;
  await page.goto('/leads/new');
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(title);
  await chooseOption(selectByName(page, 'source'), 'referral');
  const company = page.getByRole('combobox', { name: 'Company or organization', exact: true });
  await company.click();
  await company.pressSequentially('Dev Customer', { delay: 40 });
  await page
    .getByRole('option', { name: /Dev Customer Co/ })
    .first()
    .click();
  const contact = page.getByRole('combobox', { name: 'Contact person', exact: true });
  await contact.click();
  await page
    .getByRole('option', { name: new RegExp(CONTACT_NAME) })
    .first()
    .click();
  const email = page.getByRole('textbox', { name: 'Email', exact: true });
  if ((await email.inputValue()) === '') await email.fill(CONTACT_EMAIL);
  await ensureLeadOwner(page);
  await page.getByRole('button', { name: 'Create lead' }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: 'Mark contacted', exact: true }).click();
  const contacted = page.getByRole('dialog', { name: 'Mark this lead contacted?' });
  await contacted.getByRole('radio', { name: 'Call', exact: true }).click();
  await contacted.getByLabel('Note', { exact: true }).fill('Intro call');
  await contacted.getByRole('button', { name: 'Mark contacted', exact: true }).click();
  await expect(page.getByText('Moved to Contacted.')).toBeVisible();
  await page.getByRole('button', { name: 'Qualify', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Qualify this lead?' })
    .getByRole('button', { name: 'Qualify lead', exact: true })
    .click();
  await expect(page.getByText('Moved to Qualified.')).toBeVisible();

  await page.getByRole('button', { name: 'Convert to opportunity' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convert lead to opportunity' });
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Convert', exact: true }).click();
  await page.waitForURL(/\/opportunities\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  return idFromUrl(page);
}

/** Builds a quotation of one line and three milestones through the quote builder; returns its id. */
async function buildQuotation(page: Page, opportunityId: string): Promise<string> {
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  await page.goto(`/quotations/new?opportunityId=${opportunityId}&another=1`);
  await expect(page.getByRole('heading', { name: 'New quotation', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('radio', { name: 'Services', exact: true }).check();
  await page.getByRole('button', { name: 'Add line', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add line' });
  await add.getByLabel('Title').fill('QA fixture implementation');
  await page.getByRole('option', { name: 'Add "QA fixture implementation"', exact: true }).click();
  await add.getByRole('combobox', { name: 'Unit', exact: true }).fill('lot');
  await page.getByRole('option', { name: 'Add \"lot\"', exact: true }).click();
  await add.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
  await add.getByRole('textbox', { name: /^Rate \(/ }).fill('50000');
  await chooseOption(selectByLabel(add, 'Tax code'), { index: 0 });
  await add.getByRole('button', { name: 'Add line', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Quotation lines' })).toContainText(
    'QA fixture implementation',
  );
  const heading = page.getByRole('heading', { level: 1, name: /^QT-/ });
  await timeAction('save-quotation', save, heading, async () => {
    await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?saved=1/);
    await expect(heading).toBeVisible();
  });
  const id = idFromUrl(page);

  await page.goto(`/quotations/${id}/edit`);
  await page.waitForLoadState('networkidle');
  for (const [index, name] of ['Advance', 'Milestone', 'Final'].entries()) {
    await page.getByRole('button', { name: 'Add milestone' }).click();
    await page.getByLabel(`Milestone ${index + 1}`, { exact: true }).fill(name);
    await page
      .getByRole('spinbutton', { name: 'Percent (%)' })
      .nth(index)
      .fill(index === 0 ? '60' : '20');
    const due = page.getByRole('group', { name: 'Due when' }).nth(index);
    for (const [segment, digits] of [
      ['year', '2030'],
      ['month', '06'],
      ['day', String(15 + index)],
    ] as const) {
      await due.locator(`[data-type="${segment}"]`).pressSequentially(digits);
    }
  }
  await save.click();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Submit this quotation for approval?' })
    .getByRole('button', { name: 'Submit quotation' })
    .click();
  await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?submitted=1/);
  await expect(page.getByText('Approval pending', { exact: true })).toBeVisible();
  return id;
}

/** Opens an approved quotation and waits until Send is on, which is when its PDF is clean. */
async function waitUntilSendable(page: Page, id: string): Promise<Locator> {
  await page.goto(`/quotations/${id}`);
  const trigger = page.getByRole('button', { name: 'Send to customer' });
  await expect(async () => {
    await page.reload();
    await expect(trigger).toBeVisible({ timeout: 3_000 });
    await expect(trigger).not.toHaveAttribute('aria-disabled', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 120_000 });
  return trigger;
}

/** Sends an approved quotation to the seeded contact, once its PDF is clean. */
async function sendQuotation(page: Page, id: string): Promise<void> {
  const trigger = await waitUntilSendable(page, id);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: /^Send / });
  // The dialog starts on the quotation's own contact.
  await expect(dialog.getByRole('combobox', { name: 'Send to', exact: true })).toHaveValue(
    CONTACT_NAME,
  );
  await dialog.locator('footer').getByRole('button', { name: 'Send to customer' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Sent to' })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible();
}

test('qa fixtures: sales creates a confirmed order for Dev Customer Co with a 60/20/20 schedule', async ({
  browser,
  baseURL,
}) => {
  test.skip(
    process.env.BOS_E2E_P5 !== '1' ||
      process.env.BOS_E2E_P5_FIXTURES !== '1' ||
      !process.env.BASE_URL ||
      !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires the Phase 5 fixture stack',
  );
  test.setTimeout(600_000);
  const opened: Signed[] = [];
  async function as(key: string) {
    const signed = await signInAs(browser, baseURL!, key);
    opened.push(signed);
    return signed.page;
  }
  try {
    const sales = await as('sales');
    const opportunityId = await makeOpportunity(sales);
    const quotationId = await buildQuotation(sales, opportunityId);
    const number = (await sales.getByRole('heading', { level: 1 }).innerText())
      .replace(/\s+Rev\s+\d+$/i, '')
      .trim();
    const accountant = await as('accountant');
    await approveInboxRequest(accountant, number, 'Prices checked');
    await approveInboxRequest(await as('finance'), number, 'Approved for sending');
    await sendQuotation(sales, quotationId);
    await sales.goto(`/quotations/${quotationId}`);
    await sales.getByRole('button', { name: 'Record outcome' }).click();
    const outcome = sales.getByRole('dialog');
    await outcome.getByRole('radio', { name: 'Accepted' }).click();
    for (const checkbox of await outcome.getByRole('checkbox').all()) await checkbox.check();
    await outcome.getByRole('button', { name: 'Record outcome' }).click();
    await expect(outcome.getByRole('status')).toContainText(/accepted/i);
    await accountant.goto('/sales-orders');
    await accountant
      .getByRole('row')
      .filter({ hasText: number })
      .getByRole('link', { name: 'Draft order', exact: true })
      .click();
    await accountant.getByRole('button', { name: 'Confirm order' }).click();
    const confirm = accountant.getByRole('dialog');
    await confirm.locator('input[type=file]').setInputFiles({
      name: 'commercial.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('Phase 5 commercial agreement'),
    });
    await expect(confirm.getByText('Checks passed', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await confirm.getByRole('button', { name: 'Confirm order' }).click();
    await expect(accountant.getByRole('heading', { level: 1 })).toHaveText(/^SO-/);
    const orderId = idFromUrl(accountant);
    const schedule = accountant.getByRole('table', { name: 'Billing schedule' });
    await expect(schedule.getByText(/^60(?:\.0+)?%$/)).toHaveCount(1);
    await expect(schedule.getByText(/^20(?:\.0+)?%$/)).toHaveCount(2);
    await captureBoth(accountant, '17-confirmed-order');
    const pm = await as('founder');
    const project = await handOver(sales, pm, orderId);
    await pm.goto('/projects/' + project.projectId + '/board');
    const title = 'Internal delivery task ' + project.projectId;
    await pm.getByRole('button', { name: 'New work item' }).click();
    const item = pm.getByRole('dialog', { name: 'New work item' });
    await item.getByLabel('Title', { exact: true }).fill(title);
    await item.getByRole('button', { name: 'Create work item' }).click();
    await expect(item).toBeHidden();
    await expect(pm.getByRole('button', { name: title, exact: true })).toBeVisible();
    const path = resolve(process.env.BOS_E2E_P5_FIXTURE_IDS ?? '../../.dev/p5-fixture-ids.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ opportunityId, quotationId, orderId, ...project }, null, 2),
    );
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});
