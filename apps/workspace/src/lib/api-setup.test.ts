import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { getSetupStatus } from './api-setup';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['founder'] } as Session;
const body = {
  done: false,
  steps: [
    { key: 'tax-codes', label: 'Tax codes', href: '/settings/tax', done: false },
  ],
};
const reply = (value: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(value), { status })));

beforeEach(() => vi.clearAllMocks());

describe('setup status client', () => {
  it('reads the setup status from the admin route', async () => {
    reply(body);
    expect(await getSetupStatus(session)).toEqual(body);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/admin/setup-status',
      undefined,
    );
  });

  it('a bad body is a 502', async () => {
    reply({ done: 'no' });
    await expect(getSetupStatus(session)).rejects.toMatchObject({ status: 502 });
  });
});
