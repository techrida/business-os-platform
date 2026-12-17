// Payslip browser check (P7 F31, B1): a demo employee opens their own published payslip at 390 px, completes a fresh
// sign-in (prompt=login) if required and receives the PDF; the Founder sees the employee's row Published on Payroll >
// Payslips at desktop. Precondition: the F31 historical run in .github/qa/demo-data-p7.sql, rendered by the worker.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { persona } from '../../helpers/personas';
import { signInOnZitadel } from '../../helpers/zitadel-login';

const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';

function isStepUpUrl(href: string): boolean {
  try {
    const url = new URL(href);
    return (
      url.origin === authOrigin ||
      url.href.includes('/auth/login?prompt=login') ||
      url.href.includes('prompt=login')
    );
  } catch {
    return false;
  }
}

test('an employee opens their payslip at 390 px', async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const appOrigin = new URL(app).origin;
  const employee = await signInAs(browser, app, 'employee', { fresh: true });
  try {
    const page = employee.page;
    await page.setViewportSize({ width: 390, height: 844 });
    // The worker renders new published payslips on a 60 s sweep; reload until the PDF link is ready.
    await expect(async () => {
      await page.goto('/me/payslips');
      await expect(page.getByRole('heading', { level: 1, name: 'My payslips' })).toBeVisible();
      await expect(
        page.locator('main ul li').first().getByRole('link', { name: 'Open payslip' }),
      ).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 90_000 });
    const card = page.locator('main ul li').first();
    await expect(card).toBeVisible();
    await expect(card.getByText(/Net pay/)).toBeVisible();
    const month = (await card.getByRole('heading').first().innerText()).trim();
    expect(month.length).toBeGreaterThan(0);
    await fits(page);
    await page.screenshot({
      path: testInfo.outputPath('f31-payslip-employee-390.png'),
      fullPage: true,
    });

    let pdfResponse: { contentType: string } | null = null;
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (/^\/api\/me\/payslips\/[0-9a-f-]+\/document$/i.test(path) && response.status() === 200) {
        pdfResponse = { contentType: response.headers()['content-type'] ?? '' };
      }
    });
    await card.getByRole('link', { name: 'Open payslip' }).click();
    await expect
      .poll(() => pdfResponse !== null || isStepUpUrl(page.url()), { timeout: 30_000 })
      .toBe(true);
    if (pdfResponse === null) {
      await signInOnZitadel(page, persona('employee'), appOrigin);
    }
    await expect
      .poll(() => pdfResponse?.contentType ?? '', { timeout: 30_000 })
      .toContain('application/pdf');
  } finally {
    await employee.context.close();
  }

  const founder = await signInAs(browser, app, 'founder');
  try {
    const page = founder.page;
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto('/payroll/payslips');
    await expect(page.getByRole('heading', { level: 1, name: 'Payslips' })).toBeVisible();
    const row = page
      .getByRole('table', { name: 'Payslips' })
      .getByRole('row')
      .filter({ hasText: 'Anita Break' })
      .filter({ hasText: 'Published' })
      .first();
    await expect(row).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('f31-payslips-founder-1280.png'),
      fullPage: true,
    });
  } finally {
    await founder.context.close();
  }
});
