import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { jpxPdf } from '../../helpers/pdf-fixture';

async function as<T>(
  browser: Parameters<typeof signInAs>[0],
  baseURL: string | undefined,
  persona: string,
  run: (signed: Signed) => Promise<T>,
): Promise<T> {
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', persona);
  try {
    return await run(signed);
  } finally {
    await signed.context.close();
  }
}

test('shows a JPEG 2000 image inside a PDF preview', async ({ browser, baseURL }) => {
  const id = process.env.BOS_E2E_INVOICE_ISSUED ?? '';
  expect(id, 'BOS_E2E_INVOICE_ISSUED is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(120_000);

  await as(browser, baseURL, 'accountant', async ({ page }) => {
    await page.route(`**/invoices/${id}/document/preview`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'content-disposition': 'inline; filename="jpx.pdf"' },
        body: jpxPdf(),
      }),
    );
    await page.goto(`/invoices/${id}`);
    await page.getByRole('button', { name: 'View PDF', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const canvas = dialog.locator('canvas').first();
    await expect(canvas).toBeVisible();
    await expect
      .poll(
        async () => {
          const [r, g, b] = await canvas.evaluate((c: HTMLCanvasElement) =>
            Array.from(
              c
                .getContext('2d')!
                .getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data,
            ),
          );
          return r! > 150 && g! < 80 && b! < 80;
        },
        { message: 'middle pixel is not red', timeout: 15_000 },
      )
      .toBe(true);
  });
});
