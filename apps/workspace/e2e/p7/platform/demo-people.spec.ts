// Demo people (X-U08) sign in through the real ZITADEL form. Needs a stack seeded with BOS_DEMO_SEED=1, the
// compose default.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

const DEMO_SIGN_INS = [
  { key: 'hrhead', name: 'Holly Day' },
  { key: 'pmo', name: 'Miles Stone' },
] as const;

test('Holly Day and Miles Stone sign in to the workspace', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  for (const { key, name } of DEMO_SIGN_INS) {
    const signed = await signInAs(browser, app, key);
    try {
      await signed.page.goto('/');
      await expect(signed.page).not.toHaveURL((url) => url.pathname.startsWith('/auth'));
      // The sidebar shows the signed-in person's display name (components/shell/sidebar.tsx).
      await expect(signed.page.getByText(name, { exact: true }).first()).toBeVisible();
    } finally {
      await signed.context.close();
    }
  }
});
