import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getBranding } from './api-branding';
import type { Session } from './session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
// React `cache` memoizes only inside a server render. This stand-in memoizes on the arguments for the whole file, so
// the module plays one render pass (the readers under test key on nothing that changes between cases).
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
    const seen = new Map<string, R>();
    return (...args: A): R => {
      const key = JSON.stringify(args);
      if (!seen.has(key)) seen.set(key, fn(...args));
      return seen.get(key) as R;
    };
  },
}));
const shell = vi.hoisted(() => ({ readShell: vi.fn() }));
vi.mock('./api-shell', () => ({ readShell: shell.readShell }));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const session = { accessToken: 'eyJ.branding-shell.sig', roles: ['sales'] } as Session;
const acme = { displayName: 'Acme', logo: null };

beforeEach(() => vi.clearAllMocks());

describe('getBranding inside a render', () => {
  it('takes the name and logo from the shell read inside a render', async () => {
    shell.readShell.mockResolvedValue({ kind: 'ok', shell: { branding: acme } });

    expect(await getBranding(session)).toEqual(acme);
    expect(shell.readShell).toHaveBeenCalledWith(session.accessToken);
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it('answers null when the shell read failed and uses /v1/branding when the route is missing', async () => {
    shell.readShell.mockResolvedValue({ kind: 'failed' });
    expect(await getBranding(session)).toBeNull();
    expect(api.apiFetch).not.toHaveBeenCalled();

    const branded = {
      displayName: 'Acme Trading',
      logo: {
        tenantId: '00000000-0000-4000-8000-000000000001',
        documentId: '00000000-0000-4000-8000-000000000009',
      },
    };
    shell.readShell.mockResolvedValue({ kind: 'missing' });
    api.apiFetch.mockResolvedValue(Response.json(branded));
    expect(await getBranding(session)).toEqual(branded);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
    expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/branding');
  });
});
