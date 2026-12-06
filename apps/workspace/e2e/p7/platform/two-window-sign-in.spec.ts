// Two tabs that start signing in at once (X-C34, auth-login#6): the second tab reuses the first tab's login cookie,
// so finishing the sign-in in one tab leaves both signed in. Runs in the p7 project on a stack.
// On the old code ZITADEL may still recover the first tab silently, so this proves the flow end to end; the checks
// that fail on the old code are the unit tests of beginLogin and GET /auth/login.
import { expect, test } from '@playwright/test';

import { capture } from '../../helpers/p5-project';
import { persona } from '../../helpers/personas';
import { signInOnZitadel } from '../../helpers/zitadel-login';

const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';

test('two tabs that start signing in at once both end up signed in', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const appOrigin = new URL(app).origin;
  const context = await browser.newContext({
    baseURL: app,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const first = await context.newPage();
    const second = await context.newPage();

    await test.step('both tabs open the app and are sent to sign in', async () => {
      await first.goto('/');
      await second.goto('/');
      await expect.poll(() => new URL(first.url()).origin).toBe(authOrigin);
      await expect.poll(() => new URL(second.url()).origin).toBe(authOrigin);
    });

    await test.step('the first tab signs in', async () => {
      await signInOnZitadel(first, persona('sales'), appOrigin);
      expect(new URL(first.url()).origin).toBe(appOrigin);
      expect(new URL(first.url()).pathname.startsWith('/auth/error')).toBe(false);
      await expect(first.getByRole('heading', { level: 1 })).toBeVisible();
    });

    await test.step('the second tab is signed in too', async () => {
      await second.goto('/');
      expect(new URL(second.url()).origin).toBe(appOrigin);
      await expect(second.getByRole('heading', { level: 1 })).toBeVisible();
    });

    await test.step('evidence', async () => {
      await capture(first, 'x-c34-two-windows');
    });
  } finally {
    await context.close();
  }
});
