import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireSection: vi.fn(),
  getPermissionCheck: vi.fn(),
  createRuleSet: vi.fn(),
  getRuleSet: vi.fn(),
  saveRules: vi.fn(),
  submitRuleSet: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  allowed: true,
}));

vi.mock('server-only', () => ({}));
vi.mock('../guard', () => ({ requireSection: mocks.requireSection }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: mocks.getPermissionCheck,
}));
vi.mock('@/lib/api-gl-rules', () => ({
  createRuleSet: mocks.createRuleSet,
  getRuleSet: mocks.getRuleSet,
  saveRules: mocks.saveRules,
  submitRuleSet: mocks.submitRuleSet,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public body: unknown,
    ) {
      super(message);
    }
  },
}));

import { ApiError } from '@/lib/api';

import { createRuleSetAction, saveRulesAction, submitRuleSetAction } from './actions';

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const SESSION = { id: 'session' };

function form(entries: Record<string, string>): FormData {
  const result = new FormData();
  for (const [key, value] of Object.entries(entries)) result.set(key, value);
  return result;
}

function rule(eventType: string, componentKey: string, lineNo: number) {
  return {
    id: `${lineNo}${ID.slice(1)}`,
    ruleSetId: ID,
    eventType,
    componentKey,
    lineNo,
    side: 'debit',
    accountSource: 'role',
    roleKey: 'ar_control',
    linkPurpose: null,
    glAccountId: null,
    condition: null,
    carryDimensions: [],
    memoTemplate: null,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  };
}

const invoiceRules = Array.from({ length: 6 }, (_, i) => ({
  eventType: 'invoice_issued',
  componentKey: 'vat',
  lineNo: i + 1,
  side: 'credit',
  accountSource: 'role',
  roleKey: 'vat_output',
  carryDimensions: [],
}));

function error(status: number, code: string, details?: Record<string, string>) {
  return new ApiError(status, code, {
    error: {
      code,
      message: code,
      correlationId: 'f34-actions-test',
      ...(details ? { details } : {}),
    },
  });
}

beforeEach(() => {
  mocks.requireSection.mockResolvedValue(SESSION);
  mocks.getPermissionCheck.mockImplementation(() => Promise.resolve(() => mocks.allowed));
  mocks.createRuleSet.mockReset();
  mocks.getRuleSet.mockReset();
  mocks.saveRules.mockReset();
  mocks.submitRuleSet.mockReset();
  mocks.revalidatePath.mockReset();
  mocks.redirect.mockReset();
  mocks.allowed = true;
});

describe('posting rules actions', () => {
  it('keeps rules of other kinds and maps a refused line to its row', async () => {
    mocks.getRuleSet.mockResolvedValue({
      rules: [
        rule('payment_verified', 'payment', 1),
        rule('payment_verified', 'payment', 2),
        ...Array.from({ length: 6 }, (_, i) => rule('invoice_issued', 'vat', i + 1)),
      ],
    });
    const submitted = form({
      idempotencyKey: KEY,
      id: ID,
      expectedVersion: '3',
      eventType: 'invoice_issued',
      rules: JSON.stringify(invoiceRules),
    });
    mocks.saveRules.mockResolvedValueOnce({});
    const saved = await saveRulesAction({ key: KEY }, submitted);
    expect(saved.done).toBe(true);
    const saveBody = mocks.saveRules.mock.calls[0]?.[2] as {
      rules: { eventType: string }[];
    };
    expect(saveBody.rules).toHaveLength(8);
    expect(saveBody.rules.slice(0, 2).map((item) => item.eventType)).toEqual([
      'payment_verified',
      'payment_verified',
    ]);

    mocks.saveRules.mockRejectedValueOnce(
      error(422, 'rule_invalid', { 'rules.3': 'Unknown link purpose x' }),
    );
    const refused = await saveRulesAction({ key: KEY }, submitted);
    expect(refused.errors?.['row.1']).toBe('Unknown link purpose x');
    expect(refused.error).toBe('Some lines are not valid. See the marked lines.');

    const badJson = await saveRulesAction(
      { key: KEY },
      form({
        idempotencyKey: KEY,
        id: ID,
        expectedVersion: '3',
        eventType: 'invoice_issued',
        rules: '{',
      }),
    );
    expect(badJson.errors?.rules).toBe('The rules could not be read. Reload the page.');
  });

  it('checks write permission and submits or creates with form values and retry keys', async () => {
    mocks.allowed = false;
    const denied = await submitRuleSetAction(
      { key: KEY },
      form({ idempotencyKey: KEY, id: ID, expectedVersion: '3', effectiveFrom: '2026-12-01' }),
    );
    expect(denied.error).toBe('Your roles do not include changing posting rules.');
    expect(mocks.submitRuleSet).not.toHaveBeenCalled();

    mocks.allowed = true;
    mocks.submitRuleSet.mockResolvedValueOnce({ status: 'active' });
    const submitted = await submitRuleSetAction(
      { key: KEY },
      form({ idempotencyKey: KEY, id: ID, expectedVersion: '3', effectiveFrom: '2026-12-01' }),
    );
    expect(mocks.submitRuleSet).toHaveBeenCalledWith(
      SESSION,
      ID,
      { expectedVersion: 3, effectiveFrom: '2026-12-01' },
      KEY,
    );
    expect(submitted).toMatchObject({ done: true, status: 'active' });

    mocks.submitRuleSet.mockRejectedValueOnce(error(409, 'conflict'));
    const conflict = await submitRuleSetAction(
      { key: KEY },
      form({ idempotencyKey: KEY, id: ID, expectedVersion: '3', effectiveFrom: '2026-12-01' }),
    );
    expect(conflict.reload).toBe(true);

    mocks.createRuleSet.mockResolvedValueOnce({ id: ID });
    await createRuleSetAction({ key: KEY }, form({ idempotencyKey: KEY, from: 'active' }));
    expect(mocks.createRuleSet).toHaveBeenCalledWith(SESSION, { from: 'active' }, KEY);
    expect(mocks.redirect).toHaveBeenCalledWith(`/settings/posting-rules?set=${ID}`);
  });
});
