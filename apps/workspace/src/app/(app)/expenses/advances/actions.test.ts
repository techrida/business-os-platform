import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  cancelTravelAdvance: vi.fn(),
  createExpenseClaim: vi.fn(),
  createTravelAdvance: vi.fn(),
  getTravelAdvance: vi.fn(),
  linkClaimAdvance: vi.fn(),
  requestAdvanceRefund: vi.fn(),
  sendAdvanceToRecovery: vi.fn(),
  submitTravelAdvance: vi.fn(),
  updateTravelAdvance: vi.fn(),
  writeOffAdvance: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => api);
const settings = vi.hoisted(() => ({ getSetting: vi.fn(), putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => settings);
vi.mock('../../settings/guard', () => ({
  requireSection: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
}));

const actions = await import('./actions');
const { saveAdvancesAction } = await import('../../settings/people/expenses/actions');

const input = {
  purpose: 'Client visit',
  destination: 'Pokhara',
  tripStart: '2026-12-14',
  tripEnd: '2026-12-16',
  currency: 'NPR' as const,
  amount: '5000.00',
  costCenterId: '00000000-0000-4000-8000-0000000000cc',
};
const advance = {
  id: '00000000-0000-4000-8000-0000000000a1',
  number: 'ADV-0001',
  purpose: 'Trip',
  costCenterId: input.costCenterId,
  projectId: null,
  version: 2,
};

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue({ accessToken: 'test' });
  api.createTravelAdvance.mockResolvedValue(advance);
  api.updateTravelAdvance.mockResolvedValue(advance);
  api.getTravelAdvance.mockResolvedValue(advance);
  api.createExpenseClaim.mockResolvedValue({
    id: '00000000-0000-4000-8000-0000000000c1',
    version: 1,
  });
  api.linkClaimAdvance.mockResolvedValue({});
  settings.putSetting.mockResolvedValue({ version: 1 });
});

describe('travel advance actions', () => {
  it('PA1 creates or updates and maps validation and missing employee errors', async () => {
    expect(
      await actions.saveAdvanceDraftAction({ id: null, expectedVersion: null, advance: input }),
    ).toEqual({ ok: true, advance });
    expect(api.createTravelAdvance).toHaveBeenCalled();
    await actions.saveAdvanceDraftAction({ id: advance.id, expectedVersion: 2, advance: input });
    expect(api.updateTravelAdvance).toHaveBeenCalledWith(expect.anything(), advance.id, {
      expectedVersion: 2,
      advance: input,
    });

    api.createTravelAdvance.mockRejectedValueOnce({
      body: { error: { code: 'no_employee_record', message: 'missing', correlationId: 'test' } },
    });
    expect(
      await actions.saveAdvanceDraftAction({ id: null, expectedVersion: null, advance: input }),
    ).toEqual({ ok: false, message: 'You need an employee record to request an advance. Ask HR.' });
    expect(
      await actions.saveAdvanceDraftAction({
        id: null,
        expectedVersion: null,
        advance: { ...input, purpose: '' },
      }),
    ).toEqual({
      ok: false,
      message: 'Fill in the purpose, destination, trip dates, amount and cost centre.',
    });
  });

  it('PA2 settles with a claim linked to the advance', async () => {
    expect(await actions.settleWithClaimAction({ advanceId: advance.id })).toEqual({
      ok: true,
      claimId: '00000000-0000-4000-8000-0000000000c1',
    });
    expect(api.createExpenseClaim).toHaveBeenCalledWith(expect.anything(), {
      purpose: 'Settlement of ADV-0001: Trip',
      costCenterId: input.costCenterId,
    });
    expect(api.linkClaimAdvance).toHaveBeenCalledWith(
      expect.anything(),
      '00000000-0000-4000-8000-0000000000c1',
      {
        expectedVersion: 1,
        advanceId: advance.id,
      },
    );
  });

  it('PA3 saves changed settings and rejects a period outside 1 to 365 days', async () => {
    const form = new FormData();
    form.set('settlementDays', '30');
    form.set('settlementVersion', '');
    form.set('writeOffVersion', '');
    form.set('settlementSaved', '');
    form.set('writeOffSaved', 'false');
    expect((await saveAdvancesAction({ status: 'idle', message: '' }, form)).status).toBe('ok');
    expect(settings.putSetting).toHaveBeenCalledWith(
      expect.anything(),
      'expense.advance.settlement_days',
      30,
      null,
    );
    expect(settings.putSetting).toHaveBeenCalledTimes(1);

    const invalid = new FormData();
    invalid.set('settlementDays', '400');
    invalid.set('settlementVersion', '');
    invalid.set('writeOffVersion', '');
    expect(await saveAdvancesAction({ status: 'idle', message: '' }, invalid)).toMatchObject({
      status: 'error',
      message: 'Enter a whole number of days from 1 to 365.',
    });
  });
});
