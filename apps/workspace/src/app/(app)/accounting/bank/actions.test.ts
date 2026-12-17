import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'] as string[] }));
const grants = vi.hoisted(() => new Map<string, string>());
const api = vi.hoisted(() => ({ recordBankEntry: vi.fn(), confirmBankEntry: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants),
  hasGrant: (value: Map<string, string>, permission: string) => value.has(permission),
}));
vi.mock('@/lib/api-bank', () => api);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { confirmBankEntryAction, recordBankEntryAction } = await import('./actions');
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const prev = { key: KEY };
const makeForm = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ idempotencyKey: KEY, ...fields }))
    form.set(name, value);
  return form;
};

beforeEach(() => {
  grants.clear();
  vi.clearAllMocks();
});

describe('bank actions', () => {
  it('checks the live record grant and posts the selected bank and cash accounts', async () => {
    grants.set('bank.entry.record', 'all');
    api.recordBankEntry.mockResolvedValue({ id: ID });
    const result = await recordBankEntryAction(
      prev,
      makeForm({
        kind: 'transfer',
        from: `bank:${ID}`,
        to: `cash:${OTHER}`,
        amount: '125.50',
        currency: 'NPR',
        entryDate: '2026-12-14',
      }),
    );
    expect(result.done).toMatch(/second person must confirm/);
    expect(api.recordBankEntry).toHaveBeenCalledWith(
      expect.anything(),
      {
        kind: 'transfer',
        fromBankAccountId: ID,
        toCashAccountId: OTHER,
        amount: '125.50',
        currency: 'NPR',
        entryDate: '2026-12-14',
      },
      KEY,
    );
  });

  it('refuses a missing confirmation grant and sends the optional sole-eligible reason when allowed', async () => {
    const fields = {
      entryId: ID,
      expectedVersion: '1',
      soleEligibleReason: ' I am the only approver ',
    };
    expect((await confirmBankEntryAction(prev, makeForm(fields))).error).toMatch(/roles/i);
    expect(api.confirmBankEntry).not.toHaveBeenCalled();

    grants.set('bank.entry.confirm', 'all');
    api.confirmBankEntry.mockResolvedValue({ id: ID });
    expect((await confirmBankEntryAction(prev, makeForm(fields))).done).toMatch(
      /confirmed and numbered/,
    );
    expect(api.confirmBankEntry).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      {
        expectedVersion: 1,
        soleEligibleReason: 'I am the only approver',
      },
      KEY,
    );
  });
});
