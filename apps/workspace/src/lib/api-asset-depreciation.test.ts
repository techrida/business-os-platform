import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn<(session: Session, path: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock('./api', () => ({
  apiFetch: mocks.apiFetch,
  ApiError: class ApiError extends Error {
    constructor(
      public readonly status: number,
      message: string,
      public readonly body?: unknown,
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
  readBody: async (response: Response) => {
    const text = await response.text();
    if (text === '') return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  },
}));

import { getAssetDisposal } from './api-asset-depreciation';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: ID,
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'test-token',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('getAssetDisposal', () => {
  it('returns null when NestJS serialises a null disposal as an empty 200 body', async () => {
    mocks.apiFetch.mockResolvedValueOnce(new Response('', { status: 200 }));
    await expect(getAssetDisposal(session, ID)).resolves.toBeNull();
  });

  it('returns null when the API responds with JSON null', async () => {
    mocks.apiFetch.mockResolvedValueOnce(
      new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    await expect(getAssetDisposal(session, ID)).resolves.toBeNull();
  });

  it('returns the parsed disposal DTO when one exists', async () => {
    const dto = {
      id: ID,
      assetId: ID,
      disposedOn: '2026-12-17',
      kind: 'scrap',
      proceeds: '0.00',
      proceedsBankAccountId: null,
      approvalRequestId: USER,
      status: 'pending_approval',
      requestedBy: USER,
      nbvNpr: '116666.67',
      gainLossNpr: '-116666.67',
      postedAt: null,
      version: 1,
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z',
    };
    mocks.apiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(dto), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(getAssetDisposal(session, ID)).resolves.toEqual(dto);
  });

  it('throws 502 on an invalid body', async () => {
    mocks.apiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(getAssetDisposal(session, ID)).rejects.toMatchObject({ status: 502 });
  });
});
