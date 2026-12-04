import { describe, expect, it, vi } from 'vitest';

import { checkSession, SESSION_WATCH_INTERVAL_MS, signInHref } from './session-watch';

const answer = (status: number) => () => Promise.resolve(new Response(null, { status }));

describe('the portal session watch (PROD-U40: an idle tab lands on sign-in)', () => {
  it('sends the tab to sign-in, back to the same page, once the session is gone', async () => {
    const navigate = vi.fn();
    const outcome = await checkSession({
      fetchSession: answer(401),
      navigate,
      location: { pathname: '/projects/p1', search: '?tab=files' },
    });
    expect(outcome).toBe('signed-out');
    expect(navigate).toHaveBeenCalledWith('/auth/login?returnTo=%2Fprojects%2Fp1%3Ftab%3Dfiles');
  });

  it('stays on the page while signed in, while the store cannot tell, and when offline', async () => {
    const navigate = vi.fn();
    const location = { pathname: '/', search: '' };
    expect(await checkSession({ fetchSession: answer(204), navigate, location })).toBe('signed-in');
    expect(await checkSession({ fetchSession: answer(503), navigate, location })).toBe('unknown');
    expect(
      await checkSession({
        fetchSession: () => Promise.reject(new TypeError('offline')),
        navigate,
        location,
      }),
    ).toBe('unknown');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('checks often enough that an idle tab does not keep data up for long', () => {
    expect(SESSION_WATCH_INTERVAL_MS).toBeLessThanOrEqual(30_000);
    expect(signInHref({ pathname: '/vendor', search: '' })).toBe('/auth/login?returnTo=%2Fvendor');
  });
});
