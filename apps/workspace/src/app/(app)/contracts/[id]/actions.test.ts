import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import {
  discardContractAction,
  reviseContractAction,
  saveClausesAction,
  submitContractAction,
  terminateContractAction,
  type ContractActionState,
} from './actions';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  updateContractVersion: vi.fn(),
  submitContractVersion: vi.fn(),
  discardContractVersion: vi.fn(),
  reviseContract: vi.fn(),
  terminateContract: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-contracts', () => ({
  updateContractVersion: mocks.updateContractVersion,
  submitContractVersion: mocks.submitContractVersion,
  discardContractVersion: mocks.discardContractVersion,
  reviseContract: mocks.reviseContract,
  terminateContract: mocks.terminateContract,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

const C = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const prev: ContractActionState = { key: KEY };
const session = { accessToken: 't', orgKind: 'staff', roles: ['sales'] };

function form(entries: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
}
const base = { contractId: C, versionId: V, expectedVersion: '3', idempotencyKey: KEY };
const clauses = {
  'clauses.0.key': 'parties',
  'clauses.0.title': 'Parties',
  'clauses.0.body': 'A and B',
  'clauses.1.key': 'price',
  'clauses.1.title': 'Price',
  'clauses.1.body': '10',
};
const answer = (status: string) => ({ id: C, currentVersion: { status } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
});

describe('contract page actions', () => {
  it('declares every exported server action async for the Next.js build', () => {
    for (const action of [
      saveClausesAction,
      submitContractAction,
      discardContractAction,
      reviseContractAction,
      terminateContractAction,
    ]) {
      expect(action.constructor.name).toBe('AsyncFunction');
    }
  });

  it('W4 actions check input, call the API once and say what happened', async () => {
    // Missing expectedVersion: the API is not called and the page is told to reload.
    const bad = await saveClausesAction(prev, form({ ...base, expectedVersion: '', ...clauses }));
    expect(bad).toMatchObject({ reload: true });
    expect(mocks.updateContractVersion).not.toHaveBeenCalled();

    // Two clauses and the form key reach the API.
    mocks.updateContractVersion.mockResolvedValue(answer('draft'));
    const saved = await saveClausesAction(prev, form({ ...base, ...clauses }));
    expect(saved.saved).toBe('Saved.');
    expect(mocks.updateContractVersion).toHaveBeenCalledWith(
      session,
      C,
      V,
      {
        clauses: [
          { key: 'parties', title: 'Parties', body: 'A and B' },
          { key: 'price', title: 'Price', body: '10' },
        ],
        expectedVersion: 3,
      },
      KEY,
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/contracts/${C}`);

    // A stale page: reload, and a new key because a 4xx is a final answer.
    const body = { error: { code: 'conflict', message: 'm', correlationId: 'abcdefgh' } };
    mocks.updateContractVersion.mockRejectedValue(new ApiError(409, 'x', body));
    const stale = await saveClausesAction(prev, form({ ...base, ...clauses }));
    expect(stale.reload).toBe(true);
    expect(stale.key).not.toBe(KEY);

    // A server error may have landed: the same key goes again.
    mocks.updateContractVersion.mockRejectedValue(new ApiError(503, 'x'));
    const down = await saveClausesAction(prev, form({ ...base, ...clauses }));
    expect(down.key).toBe(KEY);
    expect(down.error).toBe('The contract could not be saved right now. Try again.');

    mocks.submitContractVersion.mockResolvedValue(answer('pending_approval'));
    expect((await submitContractAction(prev, form(base))).saved).toBe('Sent for approval.');
    mocks.submitContractVersion.mockResolvedValue(answer('approved'));
    expect((await submitContractAction(prev, form(base))).saved).toBe('Approved.');

    // No grant: the roles sentence and no API call.
    mocks.getPermissionCheck.mockResolvedValue((p: string) => p !== 'contract.terminate');
    const refused = await terminateContractAction(
      prev,
      form({ contractId: C, expectedVersion: '3', idempotencyKey: KEY, reason: 'ended' }),
    );
    expect(refused.error).toBe('Your roles do not include this action on contracts.');
    expect(mocks.terminateContract).not.toHaveBeenCalled();
  });

  it('discards a draft and goes back to the list', async () => {
    mocks.discardContractVersion.mockResolvedValue(answer('discarded'));
    await expect(discardContractAction(prev, form(base))).rejects.toThrow(
      'NEXT_REDIRECT /contracts',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/contracts');
  });
});
