import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

// F20: the withholding code editor's Server Actions. Each asks the Tax section's live grant again
// (settings.finance.write or admin.settings.write), turns the typed percent into basis points and sends
// only what the person changed.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const codes = vi.hoisted(() => ({
  createWithholdingCode: vi.fn(),
  updateWithholdingCode: vi.fn(),
  retireWithholdingCode: vi.fn(),
}));
vi.mock('@/lib/api-withholding-codes', () => codes);

const { addWithholdingCodeAction, changeWithholdingCodeAction } =
  await import('./withholding-actions');

const ID = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const add = {
  code: 'tds-rent',
  name: 'TDS on rent',
  appliesTo: 'payable',
  rate: '1.5',
  effectiveFrom: '2099-01-01',
};

beforeEach(() => {
  vi.clearAllMocks();
  getMe.mockImplementation((asked) =>
    Promise.resolve(
      asked === 'finance-live'
        ? { permissions: [{ permission: 'settings.finance.write', scope: 'all' }] }
        : {},
    ),
  );
  getSession.mockResolvedValue({
    accessToken: 'finance-live',
    orgKind: 'staff',
    roles: ['sales'],
  } as Session);
  codes.createWithholdingCode.mockResolvedValue({ code: 'TDS-RENT' });
  codes.updateWithholdingCode.mockResolvedValue({ code: 'TDS-RENT' });
  codes.retireWithholdingCode.mockResolvedValue({ code: 'TDS-RENT' });
});

describe('withholding code actions', () => {
  it('adds a code with the rate in basis points and upper-case code', async () => {
    await expect(addWithholdingCodeAction(add, KEY)).resolves.toEqual({
      status: 'ok',
      message: 'Withholding code TDS-RENT added.',
    });
    expect(codes.createWithholdingCode).toHaveBeenCalledWith(
      expect.anything(),
      {
        code: 'TDS-RENT',
        name: 'TDS on rent',
        appliesTo: 'payable',
        rateBp: 150,
        effectiveFrom: '2099-01-01',
      },
      KEY,
    );
    expect(revalidatePath).toHaveBeenCalledWith('/settings/tax');
  });

  it('refuses a bad rate without calling the API', async () => {
    await expect(addWithholdingCodeAction({ ...add, rate: '1.555' }, KEY)).resolves.toEqual({
      status: 'error',
      message: 'Enter 0 to 100 with up to two decimals.',
    });
    expect(codes.createWithholdingCode).not.toHaveBeenCalled();
  });

  it('sends only the changed fields', async () => {
    await expect(
      changeWithholdingCodeAction(ID, { name: 'New', expectedVersion: 3 }, KEY),
    ).resolves.toEqual({ status: 'ok', message: 'Withholding code changed.' });
    expect(codes.updateWithholdingCode).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { name: 'New', expectedVersion: 3 },
      KEY,
    );
  });

  it("turns a 409 into the server's message and refreshes the page", async () => {
    const message = 'This code is on documents already. Retire it and create a new one.';
    codes.updateWithholdingCode.mockRejectedValue(
      new ApiError(409, 'PATCH failed', {
        error: { code: 'withholding_code_in_use', message, correlationId: 'c-1' },
      }),
    );
    const state = await changeWithholdingCodeAction(ID, { rate: '2', expectedVersion: 1 }, KEY);
    expect(state).toEqual({ status: 'error', message });
    expect(revalidatePath).toHaveBeenCalledWith('/settings/tax');
  });
});
