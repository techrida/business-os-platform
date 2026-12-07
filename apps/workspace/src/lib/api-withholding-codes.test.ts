import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createWithholdingCode,
  listAllWithholdingCodes,
  listWithholdingCodes,
  retireWithholdingCode,
  updateWithholdingCode,
} from './api-withholding-codes';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));
const session = { roles: ['accountant'] } as Session;
const row = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'TDS0',
  name: 'Pending accountant signoff',
  rateBp: 0,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
};
beforeEach(() => vi.clearAllMocks());

describe('listWithholdingCodes', () => {
  it('parses named codes and passes the staff session', async () => {
    api.apiFetch.mockResolvedValue(Response.json([row]));
    expect(await listWithholdingCodes(session)).toEqual([row]);
    expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/withholding-codes', undefined);
  });
  it('preserves an empty result and refuses malformed code IDs', async () => {
    api.apiFetch.mockResolvedValue(Response.json([]));
    expect(await listWithholdingCodes(session)).toEqual([]);
    api.apiFetch.mockResolvedValue(Response.json([{ ...row, id: 'bad' }]));
    await expect(listWithholdingCodes(session)).rejects.toMatchObject({ status: 502 });
  });
  it('preserves permission failures instead of showing no withholding', async () => {
    api.apiFetch.mockResolvedValue(
      Response.json({ error: { code: 'forbidden' } }, { status: 403 }),
    );
    await expect(listWithholdingCodes(session)).rejects.toMatchObject({ status: 403 });
  });
});

const ID = '22222222-2222-4222-8222-222222222222';
const dto = {
  id: ID,
  code: 'TDS-RENT',
  name: 'TDS on rent',
  appliesTo: 'payable',
  rateBp: 1000,
  effectiveFrom: '2026-11-09',
  effectiveTo: null,
  version: 1,
  createdAt: '2026-11-09T04:00:00.000Z',
  updatedAt: '2026-11-09T04:00:00.000Z',
  isExample: false,
  signoffId: null,
  inUse: false,
};
const jsonCall = (method: string, body: unknown, key: string) => ({
  method,
  headers: { 'content-type': 'application/json', 'idempotency-key': key },
  body: JSON.stringify(body),
});

describe('withholding code editor calls (F20)', () => {
  it('lists all codes', async () => {
    api.apiFetch.mockResolvedValue(Response.json([dto]));
    expect(await listAllWithholdingCodes(session)).toEqual([dto]);
    expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/withholding-codes/all', undefined);
  });

  it('creates', async () => {
    const body = {
      code: 'TDS-RENT',
      name: 'TDS on rent',
      appliesTo: 'payable' as const,
      rateBp: 1000,
      effectiveFrom: '2026-11-09',
    };
    api.apiFetch.mockResolvedValue(Response.json(dto, { status: 201 }));
    expect(await createWithholdingCode(session, body, 'key-1')).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/withholding-codes',
      jsonCall('POST', body, 'key-1'),
    );
  });

  it('updates', async () => {
    const body = { expectedVersion: 1, name: 'TDS on rent (old)' };
    api.apiFetch.mockResolvedValue(Response.json({ ...dto, version: 2, name: body.name }));
    expect(await updateWithholdingCode(session, ID, body, 'key-2')).toMatchObject({ version: 2 });
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      `/v1/withholding-codes/${ID}`,
      jsonCall('PATCH', body, 'key-2'),
    );
  });

  it('retires', async () => {
    api.apiFetch.mockResolvedValue(
      Response.json({ ...dto, version: 2, effectiveTo: '2026-11-10' }),
    );
    expect(await retireWithholdingCode(session, ID, 1, 'key-3')).toMatchObject({
      effectiveTo: '2026-11-10',
    });
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      `/v1/withholding-codes/${ID}/retire`,
      jsonCall('POST', { expectedVersion: 1 }, 'key-3'),
    );
  });
});
