import { expect, test, type Page } from '@playwright/test';

import { idFromUrl } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test.use({ actionTimeout: 30_000 });

let batchId = '';

async function until(page: Page, path: string, text: string | RegExp): Promise<void> {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else if (character !== undefined) {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

async function readDownload(page: Page): Promise<string> {
  const downloadReady = page.waitForEvent('download');
  await page.getByRole('link', { name: /Download bank file/ }).click();
  const download = await downloadReady;
  const stream = await download.createReadStream();
  if (stream === null) throw new Error('Bank file download did not provide a readable stream.');
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stream) {
    if (typeof chunk === 'string') text += chunk;
    else if (chunk instanceof Uint8Array) text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

test('E1 exports a bank file and confirms the outcomes for two payments', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const base = baseURL ?? 'https://app.localhost';
  const preparer = await signInAs(browser, base, 'accountant');
  const finance = await signInAs(browser, base, 'finance');
  try {
    await preparer.page.goto('/payables/batches');
    await expect(
      preparer.page.getByRole('heading', { level: 1, name: 'Payment batches' }),
    ).toBeVisible();
    await preparer.page.getByRole('button', { name: 'New batch', exact: true }).click();
    const createDialog = preparer.page.getByRole('dialog', { name: 'New payment batch' });
    const account = createDialog.getByLabel('Paying account', { exact: true });
    const accountValues = await account
      .locator('option')
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).filter(Boolean),
      );
    const payments = createDialog.locator('input[name="payoutIds"]');
    let chosen = false;
    for (const accountId of accountValues) {
      await account.selectOption(accountId);
      if ((await payments.count()) >= 2) {
        chosen = true;
        break;
      }
    }
    expect(
      chosen,
      'the QA stack has at least two recorded, unbatched bank transfers on one active account',
    ).toBe(true);
    await payments.nth(0).check();
    await payments.nth(1).check();
    await createDialog.getByRole('button', { name: 'Create batch', exact: true }).click();
    await expect(preparer.page).toHaveURL(/\/payables\/batches\/[0-9a-f-]{36}$/);
    batchId = idFromUrl(preparer.page);

    await expect(preparer.page.getByText('Format not confirmed by the bank').first()).toBeVisible();
    await preparer.page.getByRole('button', { name: 'Export bank file', exact: true }).click();
    const exportDialog = preparer.page.getByRole('dialog', { name: 'Export bank file' });
    await exportDialog.getByRole('button', { name: 'Export bank file', exact: true }).click();
    await expect(exportDialog.getByText('The bank file is ready to download.')).toBeVisible();
    await exportDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await until(preparer.page, `/payables/batches/${batchId}`, 'Download bank file');

    const rawLines = (await readDownload(preparer.page)).trimEnd().split(/\r?\n/);
    const rows = rawLines.map(parseCsvRow);
    expect(rawLines[0]).toBe('"Format not confirmed by the bank"');
    expect(rows[1]?.slice(0, 2)).toEqual(['Batch', 'Line']);
    expect(rows[2]?.slice(0, 2)).toEqual([expect.any(String), '1']);
    expect(rows[3]?.slice(0, 2)).toEqual([expect.any(String), '2']);
    expect(rows).toHaveLength(4);
    for (const row of rows.slice(2)) expect(row[3]).toMatch(/^[A-Za-z0-9]{4}$/);

    await finance.page.goto(`/payables/batches/${batchId}`);
    await finance.page.getByRole('button', { name: 'Confirm the batch', exact: true }).click();
    const confirmDialog = finance.page.getByRole('dialog', { name: 'Confirm the batch' });
    const bankReferences = confirmDialog.getByLabel('Bank reference', { exact: true });
    await bankReferences.nth(0).fill(`F14-${batchId.slice(0, 8)}-1`);
    await bankReferences.nth(1).fill(`F14-${batchId.slice(0, 8)}-2`);
    await confirmDialog.getByRole('button', { name: 'Confirm the batch', exact: true }).click();
    await expect(confirmDialog.getByText('The batch was confirmed.')).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await until(finance.page, `/payables/batches/${batchId}`, /PV-/);
    const payoutLinks = finance.page
      .getByRole('table', { name: 'Payments in this batch' })
      .getByRole('link');
    await expect(payoutLinks).toHaveCount(2);
    for (const link of await payoutLinks.all()) await expect(link).toContainText('PV-');
  } finally {
    await Promise.all([preparer.context.close(), finance.context.close()]);
  }
});

test('E2 payment batch list and detail fit a phone', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  expect(batchId, 'E1 creates the payment batch used by the phone check').not.toBe('');
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const page = signed.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/payables/batches');
    await expect(page.getByRole('heading', { level: 1, name: 'Payment batches' })).toBeVisible();
    await fits(page);
    await capture(page, 'f14-payment-batches-list');
    await page.goto(`/payables/batches/${batchId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Batch details' })).toBeVisible();
    await fits(page);
    await capture(page, 'f14-payment-batch-detail');
  } finally {
    await signed.context.close();
  }
});
