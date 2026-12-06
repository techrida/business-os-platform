import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import { listWarehouses, retireWarehouse } from './api-warehouses';
import type { Session } from './session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: mocks.apiFetch,
}));

const session = { accessToken: 't' } as Session;
const ID = '11111111-1111-4111-8111-111111111111';
const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const warehouse = {
  id: ID,
  code: 'MAIN',
  name: 'Main',
  address: null,
  status: 'active',
  isDefault: true,
  version: 3,
  locations: [],
};

function answer(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('api-warehouses', () => {
  it('calls the warehouse routes with keys and parses the views', async () => {
    mocks.apiFetch.mockImplementation(() => answer(200, [warehouse]));
    expect(await listWarehouses(session, { status: ['active', 'retired'] })).toEqual([warehouse]);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/warehouses?status=active&status=retired',
      undefined,
    );
    await listWarehouses(session, {});
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, '/v1/inventory/warehouses', undefined);

    mocks.apiFetch.mockImplementation(() => answer(200, warehouse));
    await retireWarehouse(session, ID, 3, KEY);
    const [, path, init] = mocks.apiFetch.mock.calls.at(-1) as [Session, string, RequestInit];
    expect(path).toBe(`/v1/inventory/warehouses/${ID}/retire`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ expectedVersion: 3 });
    expect(new Headers(init.headers).get('idempotency-key')).toBe(KEY);

    mocks.apiFetch.mockImplementation(() => answer(200, { ...warehouse, status: 'gone' }));
    await expect(listWarehouses(session, {})).rejects.toBeInstanceOf(ApiError);
    await expect(listWarehouses(session, {})).rejects.toMatchObject({ status: 502 });
  });
});
