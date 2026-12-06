import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const apiFetch = vi.fn<(session: unknown, path: string, init?: RequestInit) => Promise<Response>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: (session: unknown, path: string, init?: RequestInit) => apiFetch(session, path, init),
}));

const { listContracts, submitContractVersion, reviseContract } = await import('./api-contracts');

const session = { accessToken: 't', orgKind: 'staff', roles: ['sales'] } as Session;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

beforeEach(() => apiFetch.mockReset());

it('W2 contract client paths, query and keys', async () => {
  apiFetch.mockImplementation(() => Promise.resolve(Response.json([])));
  const list = await listContracts(session, { type: 'nda', view: 'all', limit: 25, offset: 0 });
  expect(apiFetch).toHaveBeenLastCalledWith(
    session,
    '/v1/contracts?type=nda&view=all&limit=25&offset=0',
    undefined,
  );
  expect(list).toEqual({ items: [], total: 0 });

  // A body that is not a contract is a 502, never passed on.
  apiFetch.mockImplementation(() => Promise.resolve(Response.json({ id: A })));
  await expect(submitContractVersion(session, A, B, { expectedVersion: 3 }, 'k1')).rejects.toThrow(
    /invalid body/,
  );
  const [, path, init] = apiFetch.mock.calls.at(-1)!;
  expect(path).toBe(`/v1/contracts/${A}/versions/${B}/submit`);
  expect(init?.method).toBe('POST');
  expect(init?.body).toBe('{"expectedVersion":3}');
  expect((init?.headers as Record<string, string>)['idempotency-key']).toBe('k1');

  await expect(
    reviseContract(session, A, { reason: 'x', expectedVersion: 1 }, 'k2'),
  ).rejects.toThrow();
  expect(apiFetch.mock.calls.at(-1)![1]).toBe(`/v1/contracts/${A}/revise`);
});
