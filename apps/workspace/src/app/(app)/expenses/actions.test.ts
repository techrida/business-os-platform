import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  createExpenseClaim: vi.fn(),
  updateExpenseClaim: vi.fn(),
  putExpenseClaimLines: vi.fn(),
  submitExpenseClaim: vi.fn(),
  cancelExpenseClaim: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => api);

const { cancelClaimAction, createClaimDraftAction, saveClaimAction, submitClaimAction } =
  await import('./actions');

const ID = '00000000-0000-4000-8000-0000000000c1';
const COST_CENTER = '00000000-0000-4000-8000-0000000000cc';
const CATEGORY = '00000000-0000-4000-8000-0000000000ca';
const header = { purpose: 'Client visit', costCenterId: COST_CENTER, projectId: null };
const lines = [
  {
    expenseDate: '2026-12-07',
    categoryId: CATEGORY,
    paymentMethod: 'cash' as const,
    currency: 'NPR' as const,
    amount: '1000',
    taxAmount: '0',
    receiptDocumentIds: [],
  },
];
const claim = (version: number) => ({ id: ID, version, status: 'draft' });
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { code, message, correlationId: 'c1' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
});

describe('claim actions', () => {
  it('save sends the header then the lines', async () => {
    api.updateExpenseClaim.mockResolvedValue(claim(3));
    api.putExpenseClaimLines.mockResolvedValue(claim(4));
    const result = await saveClaimAction({ id: ID, expectedVersion: 2, header, lines });

    expect(result).toEqual({ ok: true, claim: claim(4) });
    expect(api.updateExpenseClaim).toHaveBeenCalledWith(session, ID, {
      expectedVersion: 2,
      claim: header,
    });
    expect(api.putExpenseClaimLines).toHaveBeenCalledWith(session, ID, {
      expectedVersion: 3,
      lines,
    });
    expect(api.updateExpenseClaim.mock.invocationCallOrder[0]).toBeLessThan(
      api.putExpenseClaimLines.mock.invocationCallOrder[0] ?? 0,
    );
    expect(cache.revalidatePath).toHaveBeenCalledWith('/expenses');
  });

  it('refusals turn into plain messages', async () => {
    api.updateExpenseClaim.mockResolvedValue(claim(3));
    api.putExpenseClaimLines.mockRejectedValue(
      refusal(409, 'fx_rate_stale', 'The USD rate is older than 7 days.'),
    );
    const save = await saveClaimAction({ id: ID, expectedVersion: 2, header, lines });
    expect(save).toMatchObject({
      ok: false,
      message: 'The exchange rate for a line is out of date. Ask Finance to add a current rate.',
    });

    api.createExpenseClaim.mockRejectedValue(
      refusal(409, 'no_employee_record', 'You have no employee record.'),
    );
    const create = await createClaimDraftAction(header);
    expect(create).toEqual({
      ok: false,
      message: 'You need an employee record to file expenses. Ask HR.',
    });

    api.cancelExpenseClaim.mockRejectedValue(
      refusal(409, 'expense_claim_status_invalid', 'This claim cannot be cancelled now.'),
    );
    expect(await cancelClaimAction({ id: ID, expectedVersion: 3 })).toEqual({
      ok: false,
      message: 'This claim cannot be cancelled now.',
    });
  });

  it("submit reuses the form's key", async () => {
    // The form's own UUID (named so the secret scanner does not read it as a credential).
    const formUuid = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
    api.submitExpenseClaim.mockResolvedValue({ ...claim(4), status: 'submitted' });
    const result = await submitClaimAction({ id: ID, expectedVersion: 3, key: formUuid });
    expect(result.ok).toBe(true);
    expect(api.submitExpenseClaim).toHaveBeenCalledWith(
      session,
      ID,
      { expectedVersion: 3 },
      formUuid,
    );

    api.submitExpenseClaim.mockRejectedValue(
      refusal(
        409,
        'expense_receipt_required',
        'Line 1 needs a receipt that has passed the file check.',
      ),
    );
    expect(await submitClaimAction({ id: ID, expectedVersion: 3, key: formUuid })).toEqual({
      ok: false,
      message: 'Line 1 needs a receipt that has passed the file check.',
    });
  });
});
