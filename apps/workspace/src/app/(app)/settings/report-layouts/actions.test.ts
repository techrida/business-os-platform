import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const nav = vi.hoisted(() => ({ redirect: vi.fn() }));
vi.mock('next/navigation', () => nav);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../guard', () => guard);
const permissions = vi.hoisted(() => ({ getPermissionCheck: vi.fn() }));
vi.mock('@/lib/live-permissions', () => permissions);
const api = vi.hoisted(() => ({
  createReportLayout: vi.fn(),
  saveReportLayout: vi.fn(),
  activateReportLayout: vi.fn(),
}));
vi.mock('@/lib/api-gl-reports', () => api);

const { activateLayoutAction, createLayoutAction, saveLayoutAction } = await import('./actions');
const { IDLE } = await import('../action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const inProgressError = () =>
  new ApiError(409, 'in progress', {
    error: {
      code: 'conflict',
      message: 'A request with this Idempotency-Key is already in progress',
      correlationId: 'c1',
    },
  });

const conflictError = () =>
  new ApiError(409, 'conflict', {
    error: {
      code: 'conflict',
      message: 'Already exists',
      correlationId: 'c1',
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  permissions.getPermissionCheck.mockResolvedValue(() => true);
});

describe('report-layouts actions idempotency key handling', () => {
  it('preserves idempotencyKey on 409 idempotency_in_progress across create, save, and activate', async () => {
    api.createReportLayout.mockRejectedValueOnce(inProgressError());
    const created = await createLayoutAction(
      IDLE,
      form({ kind: 'profit_and_loss', name: 'P&L 2026', idempotencyKey: KEY }),
    );
    expect(created.status).toBe('error');
    expect(created.fields?.idempotencyKey).toBe(KEY);

    api.saveReportLayout.mockRejectedValueOnce(inProgressError());
    const saved = await saveLayoutAction(
      IDLE,
      form({
        id: ID,
        expectedVersion: '1',
        name: 'P&L 2026',
        lines: '[]',
        idempotencyKey: KEY,
      }),
    );
    expect(saved.status).toBe('error');
    expect(saved.fields?.idempotencyKey).toBe(KEY);

    api.activateReportLayout.mockRejectedValueOnce(inProgressError());
    const activated = await activateLayoutAction(
      IDLE,
      form({ id: ID, expectedVersion: '1', idempotencyKey: KEY }),
    );
    expect(activated.status).toBe('error');
    expect(activated.fields?.idempotencyKey).toBe(KEY);
  });

  it('rotates idempotencyKey on a final 4xx error', async () => {
    api.createReportLayout.mockRejectedValueOnce(conflictError());
    const created = await createLayoutAction(
      IDLE,
      form({ kind: 'profit_and_loss', name: 'P&L 2026', idempotencyKey: KEY }),
    );
    expect(created.status).toBe('error');
    expect(created.fields?.idempotencyKey).toMatch(UUID);
    expect(created.fields?.idempotencyKey).not.toBe(KEY);
  });
});
