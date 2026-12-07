// S02 against the real stack: with "Emails to vendors" on for the demo company (.github/qa/demo-data-p7.sql), opening
// an RFQ emails the invited vendor, and the email shows on Settings > Email delivery. BOS_E2E_S02_RFQ_PR_ID is this
// spec's own department-approved purchase request PR-QA-S02 (an RFQ uses its request up, so it shares none with the
// p4 specs), set by .github/qa/export-ids.sh. The fixture gives Dev Vendor Co a primary contact with an email.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';

const PR_ID = process.env.BOS_E2E_S02_RFQ_PR_ID ?? '';

test("an invited vendor's email shows on the Email delivery page", async ({ browser, baseURL }) => {
  expect(PR_ID, 'BOS_E2E_S02_RFQ_PR_ID is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;

    await test.step('open the RFQ inviting Dev Vendor Co', async () => {
      await page.goto(`/procurement/rfqs/new?pr=${PR_ID}`);
      await expect(page.locator('input[type="hidden"][name="purchaseRequestId"]')).toHaveValue(
        PR_ID,
      );
      await fillDateField(page, 'Quotation deadline', '2030-01-15', '17:00');
      await page
        .getByRole('group', { name: /Invited vendors/ })
        .getByRole('checkbox', { name: 'Dev Vendor Co', exact: true })
        .check();
      await page.getByRole('button', { name: 'Open RFQ' }).click();
      await expect(page).toHaveURL(/\/procurement\/rfqs\/[0-9a-f-]{36}\?created=1/);
    });

    // The loading route also has a level-one heading ("Request for quotation").
    // Wait for the numbered detail, otherwise the email assertion names the loading UI.
    const heading = page.getByRole('heading', { level: 1, name: /^RFQ-\d{4}\/\d{2}-\d+$/ });
    await expect(heading).toBeVisible();
    const number = (await heading.innerText()).trim();

    await test.step('the invitation email is on the Email delivery page', async () => {
      await page.goto('/settings/email-delivery?show=all');
      await expect(
        page.getByRole('rowheader').filter({
          hasText: `Request for quotation ${number} from Techrida Pvt. Ltd.`,
        }),
      ).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
