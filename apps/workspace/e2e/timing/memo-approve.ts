import { expect, test } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';
import { createDraftMemo, signInAs, submitMemo, type Signed } from '../helpers/memo-flow';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/**
 * Timing samples for the release speed gate, run by each `memo-approve-<part>.spec.ts`: Sales submits TIMING_SAMPLES
 * fresh memos (submit-memo), then Management approves step 1 of each (approve-step-1). Drafting and opening the
 * request are not timed.
 */
export async function memoApproveTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const base = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const sales = await signInAs(browser, base, 'sales');
    opened.push(sales);
    const requestIds: string[] = [];
    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await createDraftMemo(sales.page, {
        title: `Timing memo ${i + 1} ${Date.now()}`,
        recommenders: ['Dev Management'],
        approver: 'Dev Founder',
      });
      requestIds.push(await submitMemo(sales.page));
    }

    const management = await signInAs(browser, base, 'management');
    opened.push(management);
    const page = management.page;
    for (const id of requestIds) {
      await page.goto(`/inbox/${id}`);
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Approve request' });
      await dialog.getByPlaceholder('Anything the requester should know').fill('Timing sample.');
      const recorded = page.getByText('Your approval was recorded.');
      await timeAction(
        'approve-step-1',
        dialog.getByRole('button', { name: 'Approve', exact: true }),
        recorded,
        async () => {
          await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
          await expect(recorded).toBeVisible();
        },
      );
    }
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
}
