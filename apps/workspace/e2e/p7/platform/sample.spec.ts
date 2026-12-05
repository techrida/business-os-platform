// This spec proves that a spec under e2e/p7/ runs in QA.
// A P7 unit copies its shape, not its content.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

test('p7 sample: a signed-in person sees Overview', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  try {
    await founder.page.goto('/');
    await expect(
      founder.page.getByRole('heading', {
        name: /^(Welcome back|Good (morning|afternoon|evening)(, .+)?)$/,
      }),
    ).toBeVisible();
  } finally {
    await founder.context.close();
  }
});
