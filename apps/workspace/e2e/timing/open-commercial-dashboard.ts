import { expect, test } from '@playwright/test';
import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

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
      const a = page.getByRole('heading', { name: 'Approvals waiting', exact: true });
      const b = page.getByRole('heading', { name: 'Quotations expiring', exact: true });
      await timeAction('open-commercial-dashboard', link, [a, b], async () => {
        await expect(a).toBeVisible();
        await expect(b).toBeVisible();
      });
    }
  } finally {
    await context.close();
  }
}
