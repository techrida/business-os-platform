import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ENTITY = '22222222-2222-4222-8222-222222222222';
const APP_USER = '33333333-3333-4333-8333-333333333333';
const SUB = 'zitadel-user-1';
const REVISION = '1767350000000000';

const m = vi.hoisted(() => ({
  inTx: false,
  selectRows: [] as Array<{ telemetryOptIn: boolean; revision?: string | null }>,
  updateRows: [] as Array<{ id: string; revision: string | null }>,
  updatedSets: [] as unknown[],
  auditRecord: vi.fn(),
  setPreference: vi.fn(),
  refreshConsent: vi.fn(),
  withTx: vi.fn(),
  requestTx: vi.fn(),
  principal: vi.fn(),
}));

vi.mock('../../platform/authz/principal', () => ({ principal: m.principal }));
vi.mock('../../platform/db/tx', () => ({
  READ_ONLY: { audit: 'lazy' },
  requestTx: m.requestTx,
  withTx: m.withTx,
}));
vi.mock('../../platform/audit/audit.service', () => ({ AuditService: class {} }));
vi.mock('./session-directory', () => ({ SessionDirectory: class {} }));

import { MyTelemetryService } from './my-telemetry.service';

function fakeTx() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(m.selectRows),
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => {
        m.updatedSets.push(values);
        return {
          where: () => ({
            returning: () => Promise.resolve(m.updateRows),
          }),
        };
      },
    }),
  };
}

function setup() {
  const audit = { record: m.auditRecord } as unknown as import('../../platform/audit/audit.service').AuditService;
  const directory = {
    setDiagnosticPreference: m.setPreference,
    refreshDiagnosticConsent: m.refreshConsent,
  } as unknown as import('./session-directory').SessionDirectory;
  const service = new MyTelemetryService({} as import('../../platform/db/db.module').Db, audit, directory);
  return service;
}

beforeEach(() => {
  m.inTx = false;
  m.selectRows = [{ telemetryOptIn: true, revision: REVISION }];
  m.updateRows = [{ id: APP_USER, revision: REVISION }];
  m.updatedSets = [];
  m.auditRecord.mockReset().mockResolvedValue(undefined);
  m.setPreference.mockReset().mockImplementation(async () => {
    expect(m.inTx).toBe(false);
    return true;
  });
  m.refreshConsent.mockReset().mockResolvedValue(true);
  m.withTx.mockReset().mockImplementation(async (_db, scope, actor, fn) => {
    expect(scope).toEqual({ tenantId: TENANT, organizationId: ENTITY });
    expect(actor).toMatchObject({ id: APP_USER });
    m.inTx = true;
    try {
      return await fn(fakeTx());
    } finally {
      m.inTx = false;
    }
  });
  m.requestTx.mockReset().mockReturnValue({
    scope: { tenantId: TENANT, organizationId: ENTITY },
    actor: { kind: 'user', id: APP_USER, correlationId: 'corr-12345678' },
  });
  m.principal.mockReset().mockReturnValue({
    userId: APP_USER,
    zitadelUserId: SUB,
    tenantId: TENANT,
    organizationId: ENTITY,
  });
  m.auditRecord.mockImplementation(async () => {
    expect(m.inTx).toBe(true);
  });
});

describe('MyTelemetryService.get', () => {
  it('reads the row and refreshes consent without writing the override', async () => {
    const service = setup();
    await expect(service.get()).resolves.toEqual({ optIn: true });
    expect(m.refreshConsent).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: APP_USER,
      optIn: true,
    });
    expect(m.setPreference).not.toHaveBeenCalled();
    expect(m.auditRecord).not.toHaveBeenCalled();
  });

  it('does not claim the preference was saved when the read-side refresh fails', async () => {
    const service = setup();
    m.refreshConsent.mockRejectedValueOnce(new Error('valkey down'));
    await expect(service.get()).rejects.toBeInstanceOf(ServiceUnavailableException);
    try {
      await service.get();
    } catch (err) {
      expect((err as Error).message).toMatch(/could not be checked/i);
      expect((err as Error).message).not.toMatch(/saved/i);
    }
  });

  it('refuses a missing user row before touching Valkey', async () => {
    const service = setup();
    m.selectRows = [];
    await expect(service.get()).rejects.toBeInstanceOf(NotFoundException);
    expect(m.refreshConsent).not.toHaveBeenCalled();
  });
});

describe('MyTelemetryService.update', () => {
  it('commits with row check and audit, then propagates with the committed revision', async () => {
    const service = setup();
    m.selectRows = [{ telemetryOptIn: true, revision: REVISION }];
    m.updateRows = [{ id: APP_USER, revision: REVISION }];
    await expect(service.update({ optIn: false })).resolves.toEqual({ optIn: false });

    expect(m.updatedSets).toEqual([{ telemetryOptIn: false, updatedAt: expect.any(Date) }]);
    expect(m.auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'users.telemetry_preference_changed',
        entityType: 'users',
        entityId: APP_USER,
        before: { optIn: true },
        after: { optIn: false },
        meta: { organizationId: ENTITY },
      }),
    );
    expect(m.setPreference).toHaveBeenCalledExactlyOnceWith({
      tenantId: TENANT,
      userId: APP_USER,
      optIn: false,
      revision: REVISION,
    });
    expect(m.refreshConsent).not.toHaveBeenCalled();
  });

  it('does not propagate when the row update did not touch exactly one row', async () => {
    const service = setup();
    m.updateRows = [];
    await expect(service.update({ optIn: false })).rejects.toBeInstanceOf(NotFoundException);
    expect(m.auditRecord).not.toHaveBeenCalled();
    expect(m.setPreference).not.toHaveBeenCalled();
  });

  it('skips the write and audit for an unchanged preference, re-propagating to repair any stale override', async () => {
    const service = setup();
    m.selectRows = [{ telemetryOptIn: false, revision: REVISION }];
    await expect(service.update({ optIn: false })).resolves.toEqual({ optIn: false });
    expect(m.updatedSets).toEqual([]);
    expect(m.auditRecord).not.toHaveBeenCalled();
    expect(m.refreshConsent).not.toHaveBeenCalled();
    expect(m.setPreference).toHaveBeenCalledExactlyOnceWith({
      tenantId: TENANT,
      userId: APP_USER,
      optIn: false,
      revision: REVISION,
    });
  });

  it('rejects with ConflictException when a newer preference revision already won', async () => {
    const service = setup();
    m.setPreference.mockResolvedValueOnce(false);
    await expect(service.update({ optIn: false })).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not propagate when the transaction fails', async () => {
    const service = setup();
    m.auditRecord.mockRejectedValueOnce(new Error('audit down'));
    await expect(service.update({ optIn: false })).rejects.toThrow('audit down');
    expect(m.setPreference).not.toHaveBeenCalled();
  });

  it('fails closed with a saved-but-not-propagated error, and validates the body', async () => {
    const service = setup();
    m.setPreference.mockRejectedValueOnce(new Error('valkey down'));
    try {
      await service.update({ optIn: false });
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect((err as Error).message).toMatch(/saved but could not be propagated/i);
    }
    m.setPreference.mockClear();
    await expect(service.update({ optIn: 'no' })).rejects.toBeInstanceOf(BadRequestException);
    expect(m.setPreference).not.toHaveBeenCalled();
  });
});
