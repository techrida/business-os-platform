// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DISPOSE_KEY = Symbol.for('bos.dev.menu.dispose');

function shadow(): ShadowRoot {
  const root = document.querySelector('[data-marker="BOS_DEV_MENU"]')?.shadowRoot;
  if (!root) throw new Error('The dev menu is not mounted');
  return root;
}

describe('dev menu account switch', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url === '/dev/api/accounts'
            ? Response.json({
                accounts: [
                  { id: '123', label: 'Dev Finance Two', login: 'f2', action: '/dev/api/accounts' },
                  {
                    id: '456',
                    label: 'Dev Vendor',
                    login: 'vendor',
                    action: 'https://portal.bos.test/dev/api/accounts',
                  },
                ],
              })
            : new Response(null, { status: 401 }),
        ),
      ),
    );
    localStorage.clear();
    vi.resetModules();
    await import('@bos/dev-accounts/dev-menu');
    await vi.advanceTimersByTimeAsync(1500);
  });

  afterEach(() => {
    (globalThis as Record<symbol, (() => void) | undefined>)[DISPOSE_KEY]?.();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends the page the switch was made from, read when the account is picked', async () => {
    shadow().querySelector<HTMLButtonElement>('button[aria-label="Dev menu"]')!.click();
    await vi.advanceTimersByTimeAsync(10);
    const form = shadow().querySelector<HTMLFormElement>('form[action="/dev/api/accounts"]');
    expect(form).not.toBeNull();
    expect(
      shadow().querySelector('form[action="https://portal.bos.test/dev/api/accounts"] button')
        ?.textContent,
    ).toBe('Dev Vendor');
    // A client-side navigation after the list was built: the current page is what counts.
    history.pushState(null, '', '/inbox/ee82db59?tab=history#steps');
    form!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(new FormData(form!).get('returnTo')).toBe('/inbox/ee82db59?tab=history');
  });
});
