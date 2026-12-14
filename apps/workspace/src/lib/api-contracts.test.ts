import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const apiFetch = vi.fn<(session: unknown, path: string, init?: RequestInit) => Promise<Response>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: (session: unknown, path: string, init?: RequestInit) => apiFetch(session, path, init),
}));

const {
  listContracts,
  submitContractVersion,
  reviseContract,
  countersignContract,
  sendForSignature,
} = await import('./api-contracts');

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

it('W3 signing calls use the right paths and headers', async () => {
  const request = {
    id: A,
    status: 'sent',
    documentSha256: 'a'.repeat(64),
    expiresAt: '2026-12-31T23:59:59+05:45',
    sentAt: '2026-12-01T10:00:00Z',
    sentByName: 'Kiran Rai',
    signers: [],
    events: [],
    completedAt: null,
    completedSha256: null,
    voidReason: null,
    version: 1,
  };
  apiFetch.mockImplementation(() => Promise.resolve(Response.json(request)));
  const body = {
    method: 'typed' as const,
    typedName: 'Kiran Rai',
    consent: true as const,
    consentTextVersion: '2026-12' as const,
    documentSha256: 'a'.repeat(64),
  };
  await countersignContract(session, A, body, 'key-1', 'id.tok.en');
  const [, path, firstInit] = apiFetch.mock.calls.at(-1)!;
  expect(path).toBe('/v1/contract-signature-requests/' + A + '/countersign');
  expect(firstInit?.method).toBe('POST');
  expect((firstInit?.headers as Record<string, string>)['idempotency-key']).toBe('key-1');
  expect((firstInit?.headers as Record<string, string>)['x-bos-id-token']).toBe('id.tok.en');

  await countersignContract(session, A, body, 'key-2');
  const [, , secondInit] = apiFetch.mock.calls.at(-1)!;
  expect((secondInit?.headers as Record<string, string>)['x-bos-id-token']).toBeUndefined();

  await sendForSignature(
    session,
    A,
    B,
    {
      signers: [
        { party: 'customer', userId: A, title: null },
        { party: 'company', userId: B, title: null },
      ],
      expectedVersion: 3,
    },
    'key-3',
  );
  expect(apiFetch.mock.calls.at(-1)![1]).toBe(
    '/v1/contracts/' + A + '/versions/' + B + '/signature-requests',
  );
});
