import { expect, test, type Page, type Route } from '@playwright/test';

import { fillDateField } from '../helpers/date-fields';
import { serveHarness } from './serve';

/**
 * The KYB attach dialog of one checklist row (`checklist.html`: the real ChecklistFile, no stack). A tax
 * clearance needs its expiry date: the dialog asks for it before sending, a refusal for a missing date
 * stays on the date field and clears once a date is entered, and only a file of another case asks for a
 * new upload. `pnpm --filter @bos/workspace exec playwright test --project=ui kyb-attach`.
 */

let harness: Awaited<ReturnType<typeof serveHarness>>;

test.beforeAll(async () => {
  harness = await serveHarness();
});

test.afterAll(() => {
  harness?.close();
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwazkIAAJvAXxaFZv2AAAAAElFTkSuQmCC',
  'base64',
);
const LABEL = 'Tax clearance certificate';
const EXPIRY_MESSAGE =
  'This document needs its expiry date. Enter the date on the certificate, then save.';
const NOT_THIS_CASE =
  'That file does not belong to this case. Choose the file again and upload it.';

type Attach = Record<string, string>;
type Answer = Record<string, unknown> | 'lost';

/** Answers uploads with clean files (one new document per upload) and attach calls from `answers`. */
async function stub(page: Page, answers: Answer[]) {
  const attaches: Attach[] = [];
  let uploads = 0;
  await page.route('**/verification/*/documents', async (route: Route) => {
    uploads += 1;
    const n = String(uploads).padStart(12, '0');
    await route.fulfill({
      json: {
        documentId: `00000000-0000-4000-8000-${n}`,
        versionId: `10000000-0000-4000-8000-${n}`,
        filename: `clearance-${uploads}.png`,
        sizeBytes: PNG.length,
        mimeType: 'image/png',
        status: 'clean',
      },
    });
  });
  await page.route('**/api/documents/**', (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 204 })
      : route.fulfill({ body: PNG, contentType: 'image/png' }),
  );
  await page.route('**/__actions/attach', async (route) => {
    attaches.push(route.request().postDataJSON() as Attach);
    const answer = answers.shift() ?? 'lost';
    if (answer === 'lost') await route.abort('connectionreset');
    else await route.fulfill({ json: answer });
  });
  return { attaches, uploads: () => uploads };
}

async function openWithUpload(page: Page) {
  await page.goto(`${harness.origin}/checklist.html`);
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: `Upload ${LABEL}` }).click();
  await (await choose).setFiles({ name: 'clearance.png', mimeType: 'image/png', buffer: PNG });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img')).toBeVisible();
  return dialog;
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test('a tax clearance asks for its expiry date and sends nothing without one', async ({ page }) => {
  const calls = await stub(page, []);
  const dialog = await openWithUpload(page);

  const date = dialog.getByRole('spinbutton', { name: /month.*Expiry date/i });
  await expect(date).toHaveAttribute('aria-required', 'true');
  await expect(dialog.getByText('Optional', { exact: true })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('Enter the expiry date on the certificate.')).toBeVisible();
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await shot(page, 'expiry-required-before-send');
  expect(calls.attaches).toHaveLength(0);
});

test('a refused save for a missing date clears once a date is entered, and saves the same file', async ({
  page,
}) => {
  const calls = await stub(page, [
    { key: 'k2', error: EXPIRY_MESSAGE, field: 'expiresOn' },
    { key: 'k3', attached: LABEL },
  ]);
  const dialog = await openWithUpload(page);
  await fillDateField(page, 'Expiry date', '2030-01-15');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.click();

  await expect(dialog.getByText(EXPIRY_MESSAGE)).toBeVisible();
  await expect(dialog.getByText(NOT_THIS_CASE)).toHaveCount(0);
  await shot(page, 'expiry-required-from-server');

  await fillDateField(page, 'Expiry date', '2030-01-16');
  await expect(dialog.getByText(EXPIRY_MESSAGE)).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();

  expect(calls.uploads()).toBe(1);
  expect(calls.attaches).toHaveLength(2);
  expect(calls.attaches[1]).toMatchObject({
    key: 'tax_clearance',
    documentId: calls.attaches[0]?.documentId,
    expiresOn: '2030-01-16',
    idempotencyKey: 'k2',
  });
});

test('a file of another case still needs a new upload before Save comes back', async ({ page }) => {
  const calls = await stub(page, [
    { key: 'k2', error: NOT_THIS_CASE, reupload: true },
    { key: 'k3', attached: LABEL },
  ]);
  const dialog = await openWithUpload(page);
  await fillDateField(page, 'Expiry date', '2030-01-15');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.click();

  await expect(dialog.getByText(NOT_THIS_CASE)).toBeVisible();
  await expect(save).toBeDisabled();
  await fillDateField(page, 'Expiry date', '2030-01-16');
  await expect(save).toBeDisabled();
  await shot(page, 'file-of-another-case');

  const empty = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Replace file' }).click();
  await (
    await empty
  ).setFiles({ name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) });
  await expect(dialog.getByText('That file is empty.')).toBeVisible();
  await expect(save).toBeDisabled();

  const choose = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Replace file' }).click();
  await (await choose).setFiles({ name: 'again.png', mimeType: 'image/png', buffer: PNG });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();

  expect(calls.uploads()).toBe(2);
  expect(calls.attaches[1]?.documentId).not.toBe(calls.attaches[0]?.documentId);
});

test('a save that could not be confirmed is retried with the same key and the date locked', async ({
  page,
}) => {
  const calls = await stub(page, ['lost', { key: 'k2', attached: LABEL }]);
  const dialog = await openWithUpload(page);
  await fillDateField(page, 'Expiry date', '2030-01-15');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.click();

  await expect(dialog.getByText('Save could not be confirmed. Try again.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Calendar/ })).toBeDisabled();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();

  expect(calls.attaches).toHaveLength(2);
  expect(calls.attaches[1]?.idempotencyKey).toBe(calls.attaches[0]?.idempotencyKey);
  expect(calls.attaches[1]?.documentId).toBe(calls.attaches[0]?.documentId);
});

test('an uncertain answer (same key back) keeps the key and allows only a retry', async ({
  page,
}) => {
  const calls = await stub(page, []);
  await page.unroute('**/__actions/attach');
  await page.route('**/__actions/attach', async (route) => {
    const body = route.request().postDataJSON() as Attach;
    calls.attaches.push(body);
    await route.fulfill({
      json:
        calls.attaches.length === 1
          ? { key: body.idempotencyKey, error: 'The platform did not respond. Try again.' }
          : { key: 'k3', attached: LABEL },
    });
  });
  const dialog = await openWithUpload(page);
  await fillDateField(page, 'Expiry date', '2030-01-15');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(dialog.getByText('The platform did not respond. Try again.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Replace file' })).toBeDisabled();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(calls.attaches[1]?.idempotencyKey).toBe(calls.attaches[0]?.idempotencyKey);
});

test('an item with no validity period keeps its expiry date optional', async ({ page }) => {
  await stub(page, []);
  await page.goto(`${harness.origin}/checklist.html?key=other`);
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload Other document' }).click();
  await (await choose).setFiles({ name: 'other.png', mimeType: 'image/png', buffer: PNG });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Optional', { exact: true })).toBeVisible();
  await shot(page, 'optional-expiry');
});
