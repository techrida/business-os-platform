// Saved signed-in states (X-C19): a second sign-in of a persona reuses its state; a stale state falls back to the form.
// Runs in the p7 project on a stack, like every spec under apps/workspace/e2e/p7/.
import { existsSync, writeFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { signedInStateFile, signInAs, type Signed } from '../../helpers/memo-flow';

test.describe.configure({ mode: 'serial' });

test('a second sign-in of the same persona reuses the saved state and opens no sign-in page', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const first = await signInAs(browser, app, 'sales', { fresh: true });
    opened.push(first);
    expect(first.reused).toBe(false);
    await first.context.close();
    expect(existsSync(signedInStateFile(app, 'sales'))).toBe(true);

    const second = await signInAs(browser, app, 'sales');
    opened.push(second);
    expect(second.reused).toBe(true);
    expect(new URL(second.page.url()).origin).toBe(new URL(app).origin);
  } finally {
    for (const signed of opened) await signed.context.close();
  }
});

test('a saved state that no longer opens the app falls back to the sign-in form', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const first = await signInAs(browser, app, 'management', { fresh: true });
    opened.push(first);
    await first.context.close();
    writeFileSync(
      signedInStateFile(app, 'management'),
      JSON.stringify({ cookies: [], origins: [] }),
    );

    const signed = await signInAs(browser, app, 'management');
    opened.push(signed);
    expect(signed.reused).toBe(false);
    expect(new URL(signed.page.url()).origin).toBe(new URL(app).origin);
  } finally {
    for (const signed of opened) await signed.context.close();
  }
});

test('fresh: true never reuses a saved state', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const first = await signInAs(browser, app, 'accountant');
    opened.push(first);
    await first.context.close();

    const second = await signInAs(browser, app, 'accountant', { fresh: true });
    opened.push(second);
    expect(second.reused).toBe(false);
  } finally {
    for (const signed of opened) await signed.context.close();
  }
});
