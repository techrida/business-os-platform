// Settings > Audit log against the real stack (X-S02): a Founder answers "who approved this memo" in the browser, and
// someone without audit.read has no menu entry and is sent away from the page.
import { expect, test } from '@playwright/test';

import { approveInboxRequest } from '../../helpers/fixture-flow';
import { createDraftMemo, signInAs, submitMemo } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('audit log: a Founder sees who approved a memo', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  // A memo of its own each run: the spec changes no shared fixture.
  const subject = `Audit log e2e ${new Date().toISOString()}`;

  const sales = await signInAs(browser, app, 'sales');
  let requestId: string;
  try {
    await createDraftMemo(sales.page, {
      title: subject,
      recommenders: [],
      approver: 'Dev Founder',
    });
    requestId = await submitMemo(sales.page);
  } finally {
    await sales.context.close();
  }

  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  try {
    await approveInboxRequest(page, subject, 'Approved for the audit log test');

    await test.step('the log filtered to the request names the approver', async () => {
      await page.goto(`/settings/audit?entityType=approval_request&entityId=${requestId}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
      const row = page
        .getByRole('table', { name: 'Audit events, newest first' })
        .getByRole('row')
        .filter({ hasText: 'approvals.approve' });
      await expect(row.first()).toContainText('Dev Founder');
      await row.first().getByRole('link').first().click();
      await expect(page).toHaveURL(/\/settings\/audit\/\d+$/);
      await expect(page.getByRole('heading', { name: 'Before', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'After', exact: true })).toBeVisible();
    });

    await test.step('the log fits a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/settings/audit');
      await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
      await fits(page);
      await captureBoth(page, `x-s02-audit-log-${process.env.BOS_E2E_COMMIT ?? 'local'}`);
    });
  } finally {
    await founder.context.close();
  }
});

test('audit log: someone without audit.read has no menu entry and is sent away', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const sales = await signInAs(browser, app, 'sales');
  const { page } = sales;
  try {
    // The forbidden address first: /settings may still be redirecting this user in the browser, which would abort
    // a goto started straight after it.
    await page.goto('/settings/audit');
    await expect(page).not.toHaveURL(/\/settings\/audit(\?|$)/);
    await page.goto('/settings');
    await expect(page.getByRole('link', { name: 'Audit log', exact: true })).toHaveCount(0);
  } finally {
    await sales.context.close();
  }
});
