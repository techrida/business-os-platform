// Settings > Integrations > Webhooks against the real stack (X-S05): a Founder adds a webhook, sees its signing secret
// once, sends a test, pauses, tries to resume, reads the delivery log and deletes it; an accountant is sent away.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const PATH = '/settings/integrations/webhooks';

// The signing secret is on screen between Add and Done. A failure screenshot, video, trace or the automatic
// error-context page snapshot would copy it into the QA report, so this file records nothing automatically.
// `captureBoth` below is the only capture, and it runs only after the dialog has been confirmed closed. The
// recorder reads PLAYWRIGHT_NO_COPY_PROMPT (`_takePageSnapshot` in playwright/lib/index.js) and has no
// per-file switch, so the value is set for this file and restored so other specs keep their diagnostics.
test.use({ screenshot: 'off', video: 'off', trace: 'off' });

const outerNoCopyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;

test.beforeAll(() => {
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
});

test.afterAll(() => {
  if (outerNoCopyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = outerNoCopyPrompt;
});

test.afterEach(() => {
  // A failing locator assertion attaches the page's aria snapshot to its error (`errorContext`), and the
  // recorder guard above does not cover it. Drop it for this file so a failed Copy or Done still cannot put
  // the signing secret into error-context.md or the HTML report.
  for (const error of test.info().errors) delete error.errorContext;
});

/**
 * Whether the secret is anywhere on the page. Only the boolean reaches an assertion: a locator or a failed
 * `toContain` would copy the signing secret into the Playwright report that QA uploads.
 */
async function secretOnPage(page: Page, secret: string): Promise<boolean> {
  return (await page.locator('body').innerText()).includes(secret);
}

test('webhooks: a founder adds a webhook, sees the secret once, sends a test, pauses, resumes and deletes it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  // A new name each run: the run deletes its webhook, but a lost run must not block the next.
  const name = 'QA hook ' + Date.now().toString(36);
  const { context, page } = await signInAs(browser, app, 'founder');
  try {
    await test.step('Settings > Integrations opens Webhooks', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await page.getByRole('link', { name: 'Integrations', exact: true }).first().click();
      await page.getByRole('link', { name: 'Webhooks', exact: true }).first().click();
      await expect(page).toHaveURL(new RegExp(PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
      await expect(page.getByRole('heading', { level: 1, name: 'Webhooks' })).toBeVisible();
    });

    let secret = '';
    await test.step('add a webhook that listens for a decided approval', async () => {
      await page.getByRole('button', { name: 'Add webhook' }).click();
      await page.getByLabel('Name').fill(name);
      await page.getByLabel('Address').fill('https://192.0.2.10/qa-hook');
      await page.getByRole('checkbox', { name: /approval\.decided/ }).click();
      await page.getByRole('button', { name: 'Add', exact: true }).click();
    });

    await test.step('the signing secret is shown once', async () => {
      await expect(page.getByText('This signing secret is shown once. Copy it now.')).toBeVisible();
      secret = (await page.getByTestId('token-once-value').textContent()) ?? '';
      expect(/^[0-9a-f]{64}$/.test(secret), 'the signing secret is 64 hex characters').toBe(true);
      await expect(page.getByRole('button', { name: 'Copy signing secret' })).toBeVisible();
      await page.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await secretOnPage(page, secret), 'the secret is still on the page').toBe(false);
    });

    const row = page.getByRole('row').filter({ hasText: name });

    await test.step('the row starts active with no delivery and a test reports the failed answer', async () => {
      await expect(row).toContainText('Active');
      await expect(row).toContainText('None yet');
      await page.getByRole('button', { name: `Send test to ${name}` }).click();
      await expect(page.getByText(/The test delivery failed/)).toBeVisible({ timeout: 20_000 });
    });

    await test.step('pause the webhook', async () => {
      await page.getByRole('button', { name: `Pause ${name}` }).click();
      await expect(page.getByText(`Paused ${name}.`)).toBeVisible();
      await expect(row).toContainText('Paused');
      await expect(page.getByRole('button', { name: `Resume ${name}` })).toBeVisible();
    });

    await test.step('resume explains the test and refuses to turn it on when the test fails', async () => {
      await page.getByRole('button', { name: `Resume ${name}` }).click();
      await expect(page.getByText('last seven days that have not yet been queued')).toBeVisible();
      await page.getByRole('button', { name: 'Send test and resume' }).click();
      await expect(
        page.getByText('The test delivery failed, so the webhook was not turned on.'),
      ).toBeVisible({ timeout: 20_000 });
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(row).toContainText('Paused');
    });

    await test.step('the delivery log is empty and the page fits a phone', async () => {
      await page.getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      await expect(page.getByRole('link', { name: 'All deliveries' })).toBeVisible();
      await expect(page.getByText('No deliveries yet')).toBeVisible();
      await captureBoth(page, 'x-s05-webhook-deliveries');
      await page.getByRole('link', { name: 'Webhooks', exact: true }).first().click();
      await expect(page.getByRole('heading', { level: 1, name: 'Webhooks' })).toBeVisible();
    });

    await test.step('evidence at 1280 and 390 px', async () => {
      await captureBoth(page, 'x-s05-webhooks');
    });

    await test.step('a phone sees the list without write controls and no sideways scroll', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'Webhooks' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add webhook' })).toBeHidden();
      await fits(page);
      await page.getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto(PATH);
    });

    await test.step('delete asks first, then the webhook is gone', async () => {
      await page.getByRole('button', { name: `Delete ${name}` }).click();
      await page.getByRole('button', { name: 'Delete webhook' }).click();
      await expect(page.getByText('Webhook deleted.')).toBeVisible();
      await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
    });
  } finally {
    await context.close();
  }
});

test('webhooks: an accountant cannot open webhooks', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'accountant');
  try {
    await page.goto(PATH);
    await expect(page).not.toHaveURL(new RegExp(PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Webhooks' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Integrations', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
