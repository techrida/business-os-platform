import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.contracts', () => ({ listPortalContracts: vi.fn() }));
const { listPortalContracts } = await import('../api.contracts');
const { COMMERCIAL_PORTAL_TODOS } = await import('./commercial');
const session = { accessToken: 'test-token' } as never;

afterEach(() => vi.mocked(listPortalContracts).mockReset());

describe('commercial contract to-dos', () => {
  it('shows only contracts awaiting the current customer signature', async () => {
    vi.mocked(listPortalContracts).mockResolvedValue({
      total: 2,
      items: [
        {
          id: 'a',
          number: 'CON-1',
          title: 'One',
          contractType: 'nda',
          state: 'awaiting_signature',
          sentAt: null,
          signedAt: null,
          effectiveTo: null,
        },
        {
          id: 'b',
          number: 'CON-2',
          title: 'Two',
          contractType: 'nda',
          state: 'signed',
          sentAt: null,
          signedAt: null,
          effectiveTo: null,
        },
      ],
    } as never);
    await expect(COMMERCIAL_PORTAL_TODOS[0]!.load(session)).resolves.toEqual([
      {
        id: 'a',
        title: 'Contract CON-1 is waiting for your signature',
        href: '/contracts/a/sign',
        action: 'Sign contract',
        dueOn: null,
      },
    ]);
  });

  it('returns an empty list when the API cannot be reached', async () => {
    vi.mocked(listPortalContracts).mockRejectedValue(new Error('offline'));
    await expect(COMMERCIAL_PORTAL_TODOS[0]!.load(session)).resolves.toEqual([]);
  });
});
