// X-G07: every page of both web apps carries one Content-Security-Policy with a fresh nonce, Next.js's own
// inline scripts still run under it, and an injected inline script does not.
import { execFileSync } from 'node:child_process';

import { expect, test, type Page, type Response } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture } from '../../helpers/p5-project';

const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';
/** The commit the screenshots belong to (BC-frontend §19). */
const shortSha = (
  process.env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })
)
  .trim()
  .slice(0, 7);

/** The portal is the app's sibling origin: app.<host> becomes portal.<host>. */
function portalOrigin(appBase: string): string {
  return appBase.replace('//app.', '//portal.');
}

declare global {
  interface Window {
    __cspViolations?: string[];
    __inlineRan?: number;
  }
}

/**
 * Records every CSP violation: the page's own `securitypolicyviolation` events in `window.__cspViolations`, and the
 * browser's console errors about the policy in the returned array. Call it before the first `goto`.
 */
async function watchViolations(page: Page): Promise<string[]> {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations?.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return consoleErrors;
}

/** The single Content-Security-Policy value of a page response. */
async function cspOf(response: Response | null): Promise<string> {
  expect(response, 'a page response').not.toBeNull();
  const values = (await response!.headersArray())
    .filter((header) => header.name.toLowerCase() === 'content-security-policy')
    .map((header) => header.value);
  expect(values, 'exactly one Content-Security-Policy header').toHaveLength(1);
  return values[0]!;
}

const nonceOf = (policy: string) => /'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1];

async function expectNoncePolicyOn(signed: Signed, routes: readonly string[], name: string) {
  const consoleErrors = await watchViolations(signed.page);
  for (const route of routes) {
    const response = await signed.page.goto(route);
    const policy = await cspOf(response);
    expect(policy, route).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    // Next.js's inline bootstrap scripts carry the nonce, so they ran and filled this array.
    expect(
      await signed.page.evaluate(() => Array.isArray((window as { __next_f?: unknown }).__next_f)),
      route,
    ).toBe(true);
    const label = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
    await capture(signed.page, `x-g07-${name}-${label}-${shortSha}`);
    expect(await signed.page.evaluate(() => window.__cspViolations ?? []), route).toEqual([]);
  }
  expect(consoleErrors).toEqual([]);
}

test('staff pages carry one nonce policy and raise no CSP violation', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    await expectNoncePolicyOn(
      founder,
      ['/', '/inbox', '/procurement/requests', '/memos', '/settings'],
      'staff',
    );
  } finally {
    await founder.context.close();
  }
});

test('customer portal pages carry one nonce policy and raise no CSP violation', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const customer = await signInAs(
    browser,
    portalOrigin(baseURL ?? 'https://app.localhost'),
    'customer',
  );
  try {
    await expectNoncePolicyOn(customer, ['/', '/invoices'], 'portal');
  } finally {
    await customer.context.close();
  }
});

test('each load gets a different nonce', async ({ browser, baseURL }) => {
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    const first = nonceOf(await cspOf(await founder.page.goto('/')));
    const second = nonceOf(await cspOf(await founder.page.goto('/')));
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  } finally {
    await founder.context.close();
  }
});

test('an inline script without the nonce does not run', async ({ browser, baseURL }) => {
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    await watchViolations(founder.page);
    await founder.page.goto('/');
    await founder.page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<img src="/favicon.ico?x" onerror="window.__inlineRan = 1" onload="window.__inlineRan = 1">',
      ),
    );
    await expect
      .poll(() => founder.page.evaluate(() => window.__cspViolations?.length ?? 0))
      .toBeGreaterThan(0);
    expect(await founder.page.evaluate(() => window.__inlineRan)).toBeUndefined();
  } finally {
    await founder.context.close();
  }
});

// Last in the file: signing out ends this session.
test('sign out still reaches the sign-in service', async ({ browser, baseURL }) => {
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    const policy = await cspOf(await founder.page.goto('/'));
    expect(policy).toContain(`form-action 'self' ${authOrigin}`);
    await founder.page.getByRole('button', { name: 'Sign out' }).click();
    await expect(founder.page).toHaveURL((url) => url.origin === authOrigin);
  } finally {
    await founder.context.close();
  }
});
