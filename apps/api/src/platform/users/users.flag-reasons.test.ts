// Per-person flag reasons: each flagged person's reason is read by their own id, newest first, tenant-wide, a few
// people at a time, so no tenant history is too long and one failed read blanks only that person.
// Run: pnpm --filter @bos/api exec vitest run src/platform/users/users.flag-reasons.test.ts
import type { AuditEventDto } from '@bos/contracts';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuditService } from '../audit/audit.service';
import type { Db } from '../db/db.module';
import type { TxScope } from '../db/tx';
import type { SignOutMarks } from './sign-out-marks';
import type { UserMirror } from './user-mirror';
import { UsersService } from './users.service';
import type { UsersStore } from './users.store';
import type { ZitadelAdminClient } from './zitadel-admin.client';

const A = '00000000-0000-4000-9000-00000000000a';
const B = '00000000-0000-4000-9000-00000000000b';
const scope: TxScope = {
  tenantId: '00000000-0000-4000-9000-000000000001',
  organizationId: '00000000-0000-4000-9000-000000000002',
};
const people = [
  {
    id: A,
    email: null,
    displayName: 'Mina',
    status: 'inactive',
    flaggedAt: '2026-11-23T04:30:00.000Z',
  },
  {
    id: B,
    email: null,
    displayName: 'Rich',
    status: 'inactive',
    flaggedAt: '2026-11-24T04:30:00.000Z',
  },
];

function setup() {
  const store = { listFlagged: vi.fn() };
  const audit = { list: vi.fn() };
  const service = new UsersService(
    {} as UserMirror,
    store as unknown as UsersStore,
    {} as ZitadelAdminClient,
    {} as Db,
    audit as unknown as AuditService,
    {} as SignOutMarks,
  );
  return { store, audit, service };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('UsersService.listFlagged reasons', () => {
  it("reads each flagged person's newest flag row by their own id, tenant-wide, newest first", async () => {
    const { store, audit, service } = setup();
    store.listFlagged.mockResolvedValue(people);
    const byEntity: Record<string, unknown[]> = {
      [A]: [
        { id: '30', action: 'users.name_changed', entityId: A, meta: null },
        {
          id: '20',
          action: 'identity.review_required',
          entityId: A,
          meta: { reason: 'users.lock:phase_b_failed' },
        },
        {
          id: '10',
          action: 'identity.review_required',
          entityId: A,
          meta: { reason: 'users.deactivate:phase_b_failed' },
        },
      ],
      [B]: [],
    };
    audit.list.mockImplementation((_scope: TxScope, q: { entityId?: string }) =>
      Promise.resolve((byEntity[q.entityId ?? ''] ?? []) as unknown as AuditEventDto[]),
    );

    const result = await service.listFlagged(scope);

    expect(result.map((u) => [u.id, u.reason])).toEqual([
      [A, 'users.lock:phase_b_failed'],
      [B, null],
    ]);
    expect(audit.list).toHaveBeenCalledTimes(2);
    expect(audit.list.mock.calls[0]?.[1]).toEqual({
      entityType: 'users',
      entityId: A,
      tenantWide: true,
      order: 'desc',
      from: new Date(Date.parse('2026-11-23T04:30:00.000Z') - 60_000),
      limit: 500,
    });
  });

  it("one person's failed read leaves only that person without a reason", async () => {
    const { store, audit, service } = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store.listFlagged.mockResolvedValue(people);
    audit.list.mockImplementation((_scope: TxScope, q: { entityId?: string }) => {
      if (q.entityId === A) return Promise.reject(new Error('audit unavailable'));
      return Promise.resolve([
        {
          id: '5',
          action: 'identity.review_required',
          entityId: B,
          meta: { reason: 'users.unlock:phase_b_failed' },
        },
      ] as unknown as AuditEventDto[]);
    });

    const result = await service.listFlagged(scope);

    expect(result.map((u) => [u.id, u.reason])).toEqual([
      [A, null],
      [B, 'users.unlock:phase_b_failed'],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Could not read the flag reason of 1 of 2 flagged people');
  });

  it('a person flagged before the time was kept reads their whole history', async () => {
    const { store, audit, service } = setup();
    const person = {
      id: A,
      email: null,
      displayName: 'Mina',
      status: 'inactive',
      flaggedAt: null,
    };
    store.listFlagged.mockResolvedValue([person]);
    audit.list.mockResolvedValue([]);

    const result = await service.listFlagged(scope);

    expect(result).toEqual([{ ...person, reason: null }]);
    expect(audit.list.mock.calls[0]?.[1]).toEqual({
      entityType: 'users',
      entityId: A,
      tenantWide: true,
      order: 'desc',
      from: undefined,
      limit: 500,
    });
  });

  it('reads at most ten people at once and every one of them', async () => {
    const { store, audit, service } = setup();
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: '00000000-0000-4000-9000-0000000000' + String(i).padStart(2, '0'),
      email: null,
      displayName: `Person ${i}`,
      status: 'inactive',
      flaggedAt: '2026-11-23T04:30:00.000Z',
    }));
    store.listFlagged.mockResolvedValue(many);
    let inFlight = 0;
    let max = 0;
    audit.list.mockImplementation(async () => {
      inFlight += 1;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      return [];
    });

    await service.listFlagged(scope);

    expect(audit.list).toHaveBeenCalledTimes(25);
    expect(max).toBeLessThanOrEqual(10);
  });
});
