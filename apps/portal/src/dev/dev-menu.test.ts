// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DISPOSE_KEY = Symbol.for('bos.dev.menu.dispose');

function shadow(): ShadowRoot {
  const root = document.querySelector('[data-marker="BOS_DEV_MENU"]')?.shadowRoot;
  if (!root) throw new Error('The dev menu is not mounted');
  return root;
}

describe('portal Dev menu instrumentation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_DEV_TOOLS', '1');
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
                  { id: '123', label: 'Customer', login: 'customer', action: '/dev/api/accounts' },
                  { id: '456', label: 'Vendor', login: 'vendor', action: '/dev/api/accounts' },
                  {
                    id: '789',
                    label: 'Staff',
                    login: 'staff',
                    action: 'https://workspace.bos.test/dev/api/accounts',
                  },
                ],
              })
            : Response.json({
                userId: 'portal-user',
                tenantId: 'tenant',
                organizationId: 'org',
                correlationId: 'corr',
                orgKind: 'customer',
                roles: ['viewer'],
              }),
        ),
      ),
    );
    localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    (globalThis as Record<symbol, (() => void) | undefined>)[DISPOSE_KEY]?.();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  async function loadInstrumentation() {
    await import('../instrumentation-client');
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(1500);
  }

  it('does not mount in a production profile', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '0');
    await loadInstrumentation();
    expect(document.querySelector('[data-marker="BOS_DEV_MENU"]')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['development', 'production'])('mounts under %s with devtools', async (env) => {
    vi.stubEnv('NODE_ENV', env);
    vi.stubEnv('BOS_DEV_TOOLS', env === 'development' ? '0' : '1');
    await loadInstrumentation();
    shadow().querySelector<HTMLButtonElement>('button[aria-label="Dev menu"]')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(shadow().querySelector('#bos-dev-whoami')?.textContent).toContain('portal-user');
    const forms = [...shadow().querySelectorAll('form')];
    expect(
      forms.map((form) => [form.getAttribute('action'), new FormData(form).get('account')]),
    ).toEqual([
      ['/dev/api/accounts', '123'],
      ['/dev/api/accounts', '456'],
      ['https://workspace.bos.test/dev/api/accounts', '789'],
    ]);
    history.pushState(null, '', '/vendor/invoices?status=open');
    forms[0]!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(new FormData(forms[0]).get('returnTo')).toBe('/vendor/invoices?status=open');
    expect(new FormData(forms[2]).has('returnTo')).toBe(false);
  });
});
