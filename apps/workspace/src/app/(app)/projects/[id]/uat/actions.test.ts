import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Grants } from '@/lib/grants';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fixture = vi.hoisted(() => ({
  getProject: vi.fn(),
  getGrants: vi.fn(),
  getMeOrNull: vi.fn(),
  getUatSession: vi.fn(),
  createUatSession: vi.fn(),
  resolveUatObservation: vi.fn(),
  sendUatSession: vi.fn(),
  requestUatWaiver: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ accessToken: 'test' }),
}));
vi.mock('@/lib/api-projects', () => ({ getProject: fixture.getProject }));
vi.mock('@/lib/grants', () => ({
  getGrants: fixture.getGrants,
  grantScope: (grants: Map<string, string>, permission: string) => grants.get(permission),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: fixture.getMeOrNull }));
vi.mock('@/lib/api-cr-uat', () => fixture);
vi.mock('next/cache', () => ({ revalidatePath: fixture.revalidatePath }));
import { ApiError } from '@/lib/api';
import { mutateUat, type UatCommand } from './actions';

const resolve: UatCommand = {
  kind: 'resolve',
  sessionId: id(2),
  observationId: id(3),
  body: { expectedVersion: 4, status: 'fixed' },
};
const grants: Grants = new Map([['uat.write', 'own']]);

beforeEach(() => {
  vi.clearAllMocks();
  fixture.getProject.mockResolvedValue({ id: id(1), projectManagerUserId: id(4), status: 'uat' });
  fixture.getMeOrNull.mockResolvedValue({ id: id(4) });
  fixture.getUatSession.mockResolvedValue({ projectId: id(1) });
  fixture.getGrants.mockResolvedValue(grants);
});

describe('UAT server actions', () => {
  it('passes the shown session version to resolve and revalidates its project tab', async () => {
    expect(await mutateUat(id(1), resolve)).toEqual({ ok: true });
    expect(fixture.resolveUatObservation).toHaveBeenCalledWith(
      { accessToken: 'test' },
      id(2),
      id(3),
      { status: 'fixed', expectedVersion: 4 },
    );
    expect(fixture.revalidatePath).toHaveBeenCalledWith(`/projects/${id(1)}/uat`);
  });
  it('rejects an own grant for a different project manager before writing', async () => {
    fixture.getMeOrNull.mockResolvedValue({ id: id(5) });
    expect(await mutateUat(id(1), resolve)).toMatchObject({ ok: false });
    expect(fixture.resolveUatObservation).not.toHaveBeenCalled();
  });
  it('rejects a package on another project before writing', async () => {
    fixture.getUatSession.mockResolvedValue({ projectId: id(5) });
    expect(await mutateUat(id(1), resolve)).toMatchObject({ ok: false });
    expect(fixture.resolveUatObservation).not.toHaveBeenCalled();
  });
  it('asks the caller to reload after a version conflict', async () => {
    fixture.resolveUatObservation.mockRejectedValueOnce(new ApiError(409, 'Conflict'));
    const result = await mutateUat(id(1), resolve);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('Reload the page');
    expect(fixture.revalidatePath).not.toHaveBeenCalled();
  });
  it('refuses blank waiver reason or empty selection without sending a request', async () => {
    fixture.getGrants.mockResolvedValue(new Map([['uat.waiver.request', 'all']]));
    expect(
      await mutateUat(id(1), {
        kind: 'waiver',
        sessionId: id(2),
        body: { expectedVersion: 4, observationIds: [], reason: ' ' },
      }),
    ).toMatchObject({ ok: false });
    expect(fixture.requestUatWaiver).not.toHaveBeenCalled();
  });
});
