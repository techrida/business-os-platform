import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
  getPermissionCheck: vi.fn(() => Promise.resolve(() => true)),
  readIdToken: vi.fn(() => Promise.resolve('step-up-token')),
  createEmployee: vi.fn(() => Promise.resolve({ id: '00000000-0000-4000-8000-000000000003' })),
  moveEmployeeStatus: vi.fn(),
  recordEmployeeExit: vi.fn(() => Promise.resolve({})),
  createEmployeeBankAccount: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: mocks.requireStaffSession,
  isStepUpRequired: (error: unknown) =>
    error instanceof Error && error.message === 'STEP_UP_REQUIRED',
  stepUpLoginUrl: (path: string) => `/auth/step-up?returnTo=${encodeURIComponent(path)}`,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-me', () => ({ readIdToken: mocks.readIdToken }));
vi.mock('@/lib/api-employees', () => ({
  createEmployee: mocks.createEmployee,
  moveEmployeeStatus: mocks.moveEmployeeStatus,
  recordEmployeeExit: mocks.recordEmployeeExit,
  createEmployeeBankAccount: mocks.createEmployeeBankAccount,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

import {
  addBankAccountAction,
  createEmployeeAction,
  moveStatusAction,
  recordExitAction,
  revealIdentifierAction,
} from './actions';

afterEach(() => vi.clearAllMocks());

const employeeId = '00000000-0000-4000-8000-000000000001';
const previous = { key: 'key', errors: {} };

describe('People actions', () => {
  it('refuses without permission, saves an exit, redirects after create, and requests step-up', async () => {
    mocks.getPermissionCheck.mockResolvedValueOnce((() => false) as never);
    const move = new FormData();
    move.set('employeeId', employeeId);
    move.set('move', 'activate');
    move.set('expectedVersion', '3');
    const denied = await moveStatusAction({ status: 'idle', message: '' }, move);
    expect(denied).toMatchObject({ status: 'error' });
    expect(mocks.moveEmployeeStatus).not.toHaveBeenCalled();

    const exit = new FormData();
    exit.set('employeeId', employeeId);
    exit.set('expectedVersion', '3');
    exit.set('exitDate', '2026-12-14');
    exit.set('exitReason', 'Moving abroad');
    expect(await recordExitAction({ status: 'idle', message: '' }, exit)).toMatchObject({
      status: 'ok',
      message: 'Exit recorded.',
    });
    expect(mocks.recordEmployeeExit).toHaveBeenCalledWith({ accessToken: 'test' }, employeeId, {
      expectedVersion: 3,
      exitDate: '2026-12-14',
      exitReason: 'Moving abroad',
    });

    const create = new FormData();
    create.set('employeeNo', 'E-1');
    create.set('legalName', 'Anita Break');
    create.set('employmentType', 'permanent');
    mocks.redirect.mockImplementationOnce((path: string) => {
      throw new Error(`REDIRECT:${path}`);
    });
    await expect(createEmployeeAction(previous, create)).rejects.toThrow(
      '/people/00000000-0000-4000-8000-000000000003?created=1',
    );

    const bank = new FormData();
    bank.set('employeeId', employeeId);
    bank.set('bankName', 'Bank');
    bank.set('accountName', 'Anita Break');
    bank.set('accountNumber', '123456');
    bank.set('isPrimary', 'on');
    mocks.readIdToken.mockResolvedValueOnce(undefined as never);
    expect(await addBankAccountAction({ status: 'idle', message: '' }, bank)).toMatchObject({
      message: 'STEP_UP',
    });

    await expect(revealIdentifierAction('bad-id', 'pan')).rejects.toThrow('Unknown employee');
  });
});
