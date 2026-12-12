import { expect, test } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/**
 * Timing samples for the release speed gate, run by each `open-commercial-dashboard-<part>.spec.ts`: the founder
 * opens the commercial dashboard from the reports hub and waits for both new sections. The page's `loading.tsx` is
 * gone, so the navigation is timed to the rendered page, not a framework skeleton.
 */
export async function openCommercialDashboardTiming({
  browser,
  baseURL,
}: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await page.goto('/reports');
      await page.waitForLoadState('networkidle');
      const link = page.getByRole('link', { name: 'Commercial dashboard', exact: true });
      const approvals = page.getByRole('heading', { name: 'Approvals waiting' });
      const expiring = page.getByRole('heading', { name: 'Quotations expiring' });
      await timeAction('open-commercial-dashboard', link, [approvals, expiring], async () => {
        await expect(approvals).toBeVisible();
        await expect(expiring).toBeVisible();
      });
    }
  } finally {
    await context.close();
  }
}
