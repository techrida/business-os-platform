import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../guard', () => guard);
const api = vi.hoisted(() => ({
  createCostCentre: vi.fn(),
  updateCostCentre: vi.fn(),
}));
vi.mock('@/lib/api-cost-centres', () => api);

const { changeCostCentreActiveAction, createCostCentreAction, renameCostCentreAction } =
  await import('./actions');
const { IDLE } = await import('../action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const KEY_2 = '33333333-3333-4333-8333-333333333333';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const errorBody = (code: string, message: string, details?: Record<string, string>) => ({
  error: { code, message, correlationId: 'c1', ...(details ? { details } : {}) },
});

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('add a cost centre', () => {
  it('adds a cost centre with the submitted key, re-checks the section and refreshes the page', async () => {
    api.createCostCentre.mockResolvedValue({
      id: ID,
      code: 'OPS',
      name: 'Operations',
      active: true,
    });
    const state = await createCostCentreAction(
      IDLE,
      form({ code: ' OPS ', name: 'Operations', idempotencyKey: KEY }),
    );

    expect(guard.requireSection).toHaveBeenCalledWith('cost-centres');
    expect(api.createCostCentre).toHaveBeenCalledWith(
      session,
      { code: 'OPS', name: 'Operations' },
      KEY,
    );
    expect(state).toEqual({ status: 'ok', message: 'Added OPS Operations.' });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/cost-centres');
  });

  it('puts each problem under its field and keeps what was typed, without calling the API', async () => {
    const long = 'a'.repeat(201);
    const state = await createCostCentreAction(IDLE, form({ code: '', name: long }));

    expect(api.createCostCentre).not.toHaveBeenCalled();
    expect(state.status).toBe('error');
    expect(state.fieldErrors).toEqual({
      code: 'Enter a code.',
      name: 'Keep the name to 200 characters or fewer.',
    });
    expect(state.fields).toEqual({ code: '', name: long });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it('shows a duplicate code under Code', async () => {
    api.createCostCentre.mockRejectedValue(
      new ApiError(
        409,
        'x',
        errorBody('conflict', 'This cost centre code already exists in this entity'),
      ),
    );
    const state = await createCostCentreAction(IDLE, form({ code: 'OPS', name: 'Operations' }));

    expect(state.status).toBe('error');
    expect(state.fieldErrors?.code).toBe('That code is already used');
    expect(state.fields).toEqual({ code: 'OPS', name: 'Operations' });
  });

  it('says what the user may not do on a 403', async () => {
    api.createCostCentre.mockRejectedValue(new ApiError(403, 'forbidden'));
    const state = await createCostCentreAction(IDLE, form({ code: 'OPS', name: 'Operations' }));

    expect(state).toMatchObject({
      status: 'error',
      message: "You don't have permission to add cost centres.",
    });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it('sends a fresh key when the form sent none or a malformed one', async () => {
    api.createCostCentre.mockResolvedValue({
      id: ID,
      code: 'OPS',
      name: 'Operations',
      active: true,
    });
    await createCostCentreAction(IDLE, form({ code: 'OPS', name: 'Operations' }));
    await createCostCentreAction(
      IDLE,
      form({ code: 'OPS', name: 'Operations', idempotencyKey: "x'; DROP" }),
    );

    expect(api.createCostCentre).toHaveBeenCalledTimes(2);
    for (const call of api.createCostCentre.mock.calls) {
      expect(call[2] as string).toMatch(UUID);
    }
  });
});

describe('rename a cost centre', () => {
  it('renames by id and sends the name only', async () => {
    api.updateCostCentre.mockResolvedValue({ id: ID, code: 'OPS', name: 'Ops', active: true });
    const state = await renameCostCentreAction(
      IDLE,
      form({ id: ID, name: 'Ops', idempotencyKey: KEY }),
    );

    expect(guard.requireSection).toHaveBeenCalledWith('cost-centres');
    expect(api.updateCostCentre).toHaveBeenCalledWith(session, ID, { name: 'Ops' }, KEY);
    expect(state).toEqual({ status: 'ok', message: 'Renamed to Ops.' });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/cost-centres');
  });
});

describe('deactivate and activate a cost centre', () => {
  it('deactivates and activates with the active flag only', async () => {
    api.updateCostCentre.mockResolvedValueOnce({
      id: ID,
      code: 'OPS',
      name: 'Operations',
      active: false,
    });
    const off = await changeCostCentreActiveAction(ID, false, KEY);
    api.updateCostCentre.mockResolvedValueOnce({
      id: ID,
      code: 'OPS',
      name: 'Operations',
      active: true,
    });
    const on = await changeCostCentreActiveAction(ID, true, KEY_2);

    expect(api.updateCostCentre).toHaveBeenNthCalledWith(1, session, ID, { active: false }, KEY);
    expect(api.updateCostCentre).toHaveBeenNthCalledWith(2, session, ID, { active: true }, KEY_2);
    expect(off).toEqual({ status: 'ok', message: 'Deactivated OPS Operations.' });
    expect(on).toEqual({ status: 'ok', message: 'Activated OPS Operations.' });
    expect(guard.requireSection).toHaveBeenCalledTimes(2);
    expect(guard.requireSection).toHaveBeenCalledWith('cost-centres');
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/cost-centres');
  });

  it('refuses a malformed id without calling the API', async () => {
    const renamed = await renameCostCentreAction(IDLE, form({ id: 'nope', name: 'Ops' }));
    const changed = await changeCostCentreActiveAction('nope', false, KEY);

    expect(renamed.message).toBe('That cost centre could not be found. Reload the page.');
    expect(changed.message).toBe('That cost centre could not be found. Reload the page.');
    expect(api.updateCostCentre).not.toHaveBeenCalled();
  });
});

describe('every action re-checks the section first', () => {
  it('calls no API when the guard refuses', async () => {
    guard.requireSection.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(
      createCostCentreAction(IDLE, form({ code: 'OPS', name: 'Operations' })),
    ).rejects.toThrow('NEXT_REDIRECT');
    await expect(renameCostCentreAction(IDLE, form({ id: ID, name: 'Ops' }))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    await expect(changeCostCentreActiveAction(ID, false, KEY)).rejects.toThrow('NEXT_REDIRECT');

    expect(guard.requireSection).toHaveBeenCalledTimes(3);
    expect(api.createCostCentre).not.toHaveBeenCalled();
    expect(api.updateCostCentre).not.toHaveBeenCalled();
  });
});
