import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiFetch } from './api';
import { createCostCentre, updateCostCentre } from './api-cost-centres';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const id = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';
const session = { roles: ['founder'] } as Session;

const row = { id, code: 'OPS', name: 'Operations', active: true };

const reply = (body: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => vi.clearAllMocks());

describe('cost centres client', () => {
  it('creates a cost centre with POST, a JSON body and the idempotency key', async () => {
    reply(row, 201);
    const body = { code: 'OPS', name: 'Operations' };
    expect(await createCostCentre(session, body, key)).toEqual(row);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/cost-centers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
  });

  it('changes a cost centre with PATCH on the encoded id, for a name and for the active flag', async () => {
    reply({ ...row, name: 'Ops' });
    expect(await updateCostCentre(session, id, { name: 'Ops' }, key)).toEqual({
      ...row,
      name: 'Ops',
    });
    expect(apiFetch).toHaveBeenLastCalledWith(session, `/v1/cost-centers/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ name: 'Ops' }),
    });

    reply({ ...row, active: false });
    await updateCostCentre(session, '../x', { active: false }, key);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/cost-centers/..%2Fx', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ active: false }),
    });
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('fails with 502 when the answer is not a cost centre', async () => {
    reply({ id });
    const failure = createCostCentre(session, { code: 'OPS', name: 'Operations' }, key);
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({ status: 502 });
  });
});
