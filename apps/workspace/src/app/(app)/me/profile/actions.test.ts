import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

const calls = vi.hoisted(() => ({
  updatePersonal: vi.fn(),
  getMine: vi.fn(),
  revealIdentifier: vi.fn(),
  revealBank: vi.fn(),
  readIdToken: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: calls.revalidatePath }));
// The real `isStepUpRequired` runs, so a 401 body it does not recognise fails the test.
vi.mock('@/lib/bff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bff')>()),
  requireStaffSession: () => Promise.resolve({ id: 'session', accessToken: 'test' }),
}));
vi.mock('@/lib/api-me', () => ({ readIdToken: calls.readIdToken }));
vi.mock('@/lib/api-employees', () => ({
  updateEmployeePersonal: calls.updatePersonal,
  getMyEmployee: calls.getMine,
  revealEmployeeIdentifier: calls.revealIdentifier,
  revealEmployeeBankAccount: calls.revealBank,
}));

const { revealMyBankAccountAction, revealMyIdentifierAction, savePersonalDetailsAction } =
  await import('./actions');
const { IDLE } = await import('@/app/(app)/settings/action-state');

const E1 = '11111111-1111-4111-8111-111111111111';
const BROWSER_ID = '99999999-9999-4999-8999-999999999999';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const session = { id: 'session', accessToken: 'test' };

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.getMine.mockResolvedValue({
    employee: { id: E1 },
    bankAccounts: [],
    lineManager: null,
    directReportCount: 0,
  });
  calls.readIdToken.mockResolvedValue('test-id-token');
});

describe('savePersonalDetailsAction', () => {
  it('saves personal details with the loaded version', async () => {
    calls.updatePersonal.mockResolvedValue({ id: E1 });
    const state = await savePersonalDetailsAction(
      IDLE,
      form({
        employeeId: E1,
        expectedVersion: '3',
        gender: 'male',
        personalEmail: 'tim@example.com',
        currentCountry: 'NP',
      }),
    );
    expect(state).toEqual({ status: 'ok', message: 'Personal details saved.' });
    expect(calls.updatePersonal).toHaveBeenCalledWith(session, E1, {
      expectedVersion: 3,
      personal: {
        gender: 'male',
        dateOfBirth: null,
        personalEmail: 'tim@example.com',
        personalPhone: null,
        currentAddress: null,
        permanentAddress: null,
        emergencyContact: null,
      },
    });
    expect(calls.revalidatePath).toHaveBeenCalledWith('/me/profile');
  });

  it('keeps the typed values and calls nothing when the input or the version is wrong', async () => {
    const invalid = await savePersonalDetailsAction(
      IDLE,
      form({ employeeId: E1, expectedVersion: '3', personalEmail: 'not-an-email' }),
    );
    expect(invalid).toEqual({
      status: 'error',
      message: 'Check the highlighted fields.',
      fieldErrors: { personalEmail: 'Check this value.' },
      fields: { employeeId: E1, expectedVersion: '3', personalEmail: 'not-an-email' },
    });
    const stale = await savePersonalDetailsAction(
      IDLE,
      form({ employeeId: E1, expectedVersion: '0' }),
    );
    expect(stale).toMatchObject({ status: 'error', message: 'Reload the page and try again.' });
    expect(calls.updatePersonal).not.toHaveBeenCalled();
  });

  it('saves to my own employee id, never one from the browser', async () => {
    calls.updatePersonal.mockResolvedValue({ id: E1 });
    const state = await savePersonalDetailsAction(
      IDLE,
      form({ employeeId: BROWSER_ID, expectedVersion: '3' }),
    );
    expect(state.status).toBe('ok');
    expect(calls.getMine).toHaveBeenCalledWith(session);
    expect(calls.updatePersonal).toHaveBeenCalledWith(session, E1, expect.anything());
    expect(calls.updatePersonal).not.toHaveBeenCalledWith(session, BROWSER_ID, expect.anything());
  });

  it('saves nothing for a person without an employee record', async () => {
    calls.getMine.mockResolvedValue({
      employee: null,
      bankAccounts: [],
      lineManager: null,
      directReportCount: 0,
    });
    const state = await savePersonalDetailsAction(IDLE, form({ expectedVersion: '3' }));
    expect(state).toMatchObject({
      status: 'error',
      message: 'HR has not created your employee record yet.',
    });
    expect(calls.updatePersonal).not.toHaveBeenCalled();
  });

  it('keeps a field named __proto__ as a plain key of the typed values', async () => {
    const data = form({ expectedVersion: '3', personalEmail: 'not-an-email' });
    data.set('__proto__', 'polluted');
    const state = await savePersonalDetailsAction(IDLE, data);
    expect(state.status).toBe('error');
    expect(Object.hasOwn(state.fields ?? {}, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(state.fields)).not.toBe('polluted');
    expect((state.fields as Record<string, unknown>)['personalEmail']).toBe('not-an-email');
  });

  it('says to reload when someone else saved first', async () => {
    calls.updatePersonal.mockRejectedValue(
      new ApiError(409, 'PATCH failed with 409', {
        error: {
          code: 'version_conflict',
          message: 'Someone else saved first.',
          correlationId: 'c',
        },
      }),
    );
    const state = await savePersonalDetailsAction(
      IDLE,
      form({ employeeId: E1, expectedVersion: '3' }),
    );
    expect(state.status).toBe('error');
    expect(state.message).toMatch(/Reload the page and try again\.$/);
    expect(state.fields).toEqual({ employeeId: E1, expectedVersion: '3' });
  });
});

describe('reveal actions', () => {
  it('reveal uses my own employee id, never one from the browser', async () => {
    calls.revealIdentifier.mockResolvedValue({ value: 'ABCD1234' });
    calls.revealBank.mockResolvedValue({ value: '00123456789' });
    expect(await revealMyIdentifierAction('pan')).toEqual({ value: 'ABCD1234' });
    expect(calls.revealIdentifier).toHaveBeenCalledWith(session, E1, 'pan', 'test-id-token');
    expect(await revealMyBankAccountAction(ACCOUNT)).toEqual({ value: '00123456789' });
    expect(calls.revealBank).toHaveBeenCalledWith(session, E1, ACCOUNT, 'test-id-token');
    // The actions take no employee id at all: an extra argument from the browser is ignored.
    await (revealMyIdentifierAction as (...args: unknown[]) => Promise<unknown>)('pan', BROWSER_ID);
    expect(calls.revealIdentifier).toHaveBeenLastCalledWith(session, E1, 'pan', 'test-id-token');
  });

  it('reveal without an ID token or with step_up_required asks for a fresh sign-in', async () => {
    calls.readIdToken.mockResolvedValueOnce(undefined);
    expect(await revealMyIdentifierAction('pan')).toEqual({ stepUp: true });
    expect(calls.revealIdentifier).not.toHaveBeenCalled();

    const stale = new ApiError(401, 'POST failed with 401', {
      error: { code: 'step_up_required', message: 'Sign in again.', correlationId: 'c' },
    });
    calls.revealIdentifier.mockRejectedValueOnce(stale);
    expect(await revealMyIdentifierAction('pan')).toEqual({ stepUp: true });
    calls.revealBank.mockRejectedValueOnce(stale);
    expect(await revealMyBankAccountAction(ACCOUNT)).toEqual({ stepUp: true });

    // Any other failure is not a step-up: it reaches the component, which says it could not show the value.
    calls.revealIdentifier.mockRejectedValueOnce(new ApiError(403, 'POST failed with 403', {}));
    await expect(revealMyIdentifierAction('pan')).rejects.toMatchObject({ status: 403 });
  });

  it('reveal refuses an unknown kind and a bad account id', async () => {
    await expect(
      revealMyIdentifierAction(
        'salary' as unknown as Parameters<typeof revealMyIdentifierAction>[0],
      ),
    ).rejects.toThrow('Unknown identifier');
    await expect(revealMyBankAccountAction('not-a-uuid')).rejects.toThrow();
    expect(calls.getMine).not.toHaveBeenCalled();
    expect(calls.revealIdentifier).not.toHaveBeenCalled();
    expect(calls.revealBank).not.toHaveBeenCalled();

    calls.getMine.mockResolvedValueOnce({
      employee: null,
      bankAccounts: [],
      lineManager: null,
      directReportCount: 0,
    });
    await expect(revealMyIdentifierAction('pan')).rejects.toThrow('No employee record');
    expect(calls.revealIdentifier).not.toHaveBeenCalled();
  });
});
