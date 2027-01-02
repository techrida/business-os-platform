import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../platform/config/config';
import { ActivityRepository, hashActivityContent, splitApprovedBusinessValues } from './activity.repository';
import { ActivityService } from './activity.service';
import type { ActivityPolicyService as ActivityPolicyServiceType } from './activity-policy.service';
import type { ActivityRepository as ActivityRepositoryType } from './activity.repository';

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function validEnvelope(over: Record<string, unknown> = {}) {
  return {
    v: 1,
    surface: 'workspace',
    environment: 'test',
    service: 'workspace',
    nonce: UUID(10),
    sentAtMs: Date.now(),
    binding: {
      tenantId: UUID(1),
      organizationId: UUID(2),
      idpOrgId: 'org-1',
      orgKind: 'staff',
      userId: UUID(3),
      sessionAlias: UUID(4),
      optIn: true,
      mode: 'structured',
    },
    webBuild: 'web-1',
    ingestRequestId: 'req-1',
    batch: {
      v: 1,
      policy: 3,
      build: 'client-1',
      sessionAlias: UUID(4),
      tab: UUID(5),
      doc: UUID(6),
      batch: UUID(7),
      sentMs: Date.now(),
      lost: [],
      events: [
        {
          seq: 1,
          wallMs: Date.now(),
          monoMs: 10,
          route: 'ws.leads.new',
          kind: 'form',
          stage: 'submit',
          detail: { field: 'lead.title', value: 'Acme Renewal' },
        },
      ],
    },
    ...over,
  };
}

function setup(over: {
  policy?: Record<string, unknown>;
  repo?: Record<string, unknown>;
  redis?: Record<string, unknown>;
} = {}) {
  const redis = {
    get: vi.fn<() => Promise<string | null>>(async () => '1'),
    set: vi.fn(async () => 'OK'),
    ...over.redis,
  };
  const policy = {
    envMode: 'structured',
    environment: 'test',
    getRedis: () => redis,
    evaluate: vi.fn(async () => ({
      mode: 'structured',
      policy: 3,
      leaseUntilMs: Date.now() + 60_000,
      expiresAtMs: Date.now() + 600_000,
      reason: 'ok',
    })),
    ...over.policy,
  };
  const repo = {
    isConfigured: true,
    insertBatch: vi.fn(async () => ({
      receipt: {
        batch: UUID(7),
        accepted: 1,
        duplicates: 0,
        receivedMs: Date.now(),
        leaseUntilMs: Date.now() + 60_000,
        policy: 3,
      },
      conflicts: 0,
    })),
    ...over.repo,
  };
  const alerts = { observe: vi.fn() };
  const service = new ActivityService(
    policy as unknown as ActivityPolicyServiceType,
    repo as unknown as ActivityRepositoryType,
    alerts as never,
  );
  return { service, policy, repo, alerts, redis };
}

describe('ActivityService ingest', () => {
  it('rejects disabled, invalid, mismatched service/environment and invalid portal binding', async () => {
    const off = setup({ policy: { envMode: 'off' } });
    expect((await off.service.ingest(validEnvelope())).status).toBe(403);

    const { service } = setup();
    expect((await service.ingest({ nope: true })).status).toBe(400);
    expect((await service.ingest(validEnvelope(), 'portal')).status).toBe(403);
    expect((await service.ingest(validEnvelope({ service: 'portal' }))).status).toBe(403);
    expect((await service.ingest(validEnvelope({ environment: 'prod' }))).status).toBe(409);

    const portal = validEnvelope({
      surface: 'portal',
      service: 'portal',
      binding: {
        ...(validEnvelope().binding as Record<string, unknown>),
        orgKind: 'customer',
      },
    });
    expect((await service.ingest(portal, 'portal')).body).toEqual({ error: 'invalid_binding' });

    const workspaceParty = validEnvelope({
      binding: {
        ...(validEnvelope().binding as Record<string, unknown>),
        partyId: UUID(20),
      },
    });
    expect((await service.ingest(workspaceParty)).body).toEqual({ error: 'invalid_binding' });

    const workspaceCustomer = validEnvelope({
      binding: {
        ...(validEnvelope().binding as Record<string, unknown>),
        orgKind: 'customer',
      },
    });
    expect((await service.ingest(workspaceCustomer)).body).toEqual({ error: 'invalid_binding' });

    const portalOk = validEnvelope({
      surface: 'portal',
      service: 'portal',
      binding: {
        ...(validEnvelope().binding as Record<string, unknown>),
        orgKind: 'customer',
        partyId: UUID(20),
      },
    });
    expect((await service.ingest(portalOk, 'portal')).status).toBe(200);
  });

  it('rejects mismatched alias, mismatched policy version, stale wider mode and missing consent', async () => {
    const { service, redis } = setup();
    const alias = validEnvelope();
    (alias.batch as Record<string, unknown>)['sessionAlias'] = UUID(99);
    expect((await service.ingest(alias)).status).toBe(409);

    const policyVersion = validEnvelope();
    (policyVersion.batch as Record<string, unknown>)['policy'] = 2;
    expect((await service.ingest(policyVersion)).status).toBe(409);

    const wider = validEnvelope({
      binding: {
        ...(validEnvelope().binding as Record<string, unknown>),
        mode: 'synthetic',
      },
    });
    expect((await service.ingest(wider)).body).toEqual({ error: 'mode_mismatch' });

    redis.get.mockResolvedValueOnce(null);
    expect((await service.ingest(validEnvelope())).status).toBe(403);
    redis.get.mockRejectedValueOnce(new Error('valkey down'));
    expect((await service.ingest(validEnvelope())).status).toBe(503);
  });

  it('observes loss-only batches when there are no duplicates', async () => {
    const { service, alerts, repo } = setup();
    repo.insertBatch.mockResolvedValueOnce({
      receipt: {
        batch: UUID(7),
        accepted: 0,
        duplicates: 0,
        receivedMs: Date.now(),
        leaseUntilMs: Date.now() + 60_000,
        policy: 3,
      },
      conflicts: 0,
    });
    const base = validEnvelope();
    const lossOnly = {
      ...base,
      batch: {
        ...base.batch,
        events: [],
        lost: [{ reason: 'offline', first: 1, last: 1, count: 1 }],
      },
    };
    expect((await service.ingest(lossOnly)).status).toBe(200);
    expect(alerts.observe).toHaveBeenCalledOnce();
  });

  it('rejects clock skew, replay and policy-off decisions before inserting', async () => {
    const skewed = setup();
    expect(
      (await skewed.service.ingest(validEnvelope({ sentAtMs: Date.now() - 120_000 }))).status,
    ).toBe(409);
    const futureBatch = validEnvelope();
    futureBatch.batch.sentMs = Date.now() + 120_000;
    expect((await skewed.service.ingest(futureBatch)).body).toEqual({
      error: 'clock_skew_exceeded',
    });
    const staleBatch = validEnvelope();
    staleBatch.batch.sentMs = Date.now() - 6 * 60_000;
    expect((await skewed.service.ingest(staleBatch)).body).toEqual({
      error: 'clock_skew_exceeded',
    });
    const staleEvent = validEnvelope();
    staleEvent.batch.events[0]!.wallMs = Date.now() - 20 * 60_000;
    expect((await skewed.service.ingest(staleEvent)).body).toEqual({
      error: 'clock_skew_exceeded',
    });
    const futureEvent = validEnvelope();
    futureEvent.batch.events[0]!.wallMs = Date.now() + 120_000;
    expect((await skewed.service.ingest(futureEvent)).body).toEqual({
      error: 'clock_skew_exceeded',
    });
    expect(skewed.repo.insertBatch).not.toHaveBeenCalled();

    const replay = setup({ redis: { set: vi.fn(async () => null) } });
    expect((await replay.service.ingest(validEnvelope())).body).toEqual({
      error: 'replay_detected',
    });

    const off = setup({
      policy: {
        evaluate: vi.fn(async () => ({
          mode: 'off',
          policy: 3,
          leaseUntilMs: 0,
          expiresAtMs: 0,
          reason: 'opt_out',
        })),
      },
    });
    expect((await off.service.ingest(validEnvelope())).body).toEqual({ error: 'opt_out' });
    expect(off.repo.insertBatch).not.toHaveBeenCalled();
  });

  it('returns 200, observes nonduplicate ingests with elapsed ms, and skips duplicate-only retries', async () => {
    const { service, alerts, repo } = setup();
    const ok = await service.ingest(validEnvelope());
    expect(ok.status).toBe(200);
    expect(alerts.observe).toHaveBeenCalledOnce();
    const [envArg, receiptArg, elapsed] = alerts.observe.mock.calls[0]!;
    expect(envArg.batch.batch).toBe(UUID(7));
    expect(receiptArg.accepted).toBe(1);
    expect(typeof elapsed).toBe('number');
    expect(elapsed).toBeGreaterThanOrEqual(0);

    alerts.observe.mockClear();
    repo.insertBatch.mockResolvedValueOnce({
      receipt: {
        batch: UUID(7),
        accepted: 0,
        duplicates: 1,
        receivedMs: Date.now(),
        leaseUntilMs: Date.now() + 60_000,
        policy: 3,
      },
      conflicts: 0,
    });
    const dup = await service.ingest(validEnvelope());
    expect(dup.status).toBe(200);
    expect(alerts.observe).not.toHaveBeenCalled();
  });

  it('returns 409 on sequence conflict and 503 on storage failure without raw errors', async () => {
    const conflict = setup({
      repo: {
        insertBatch: vi.fn(async () => ({ receipt: { batch: UUID(7), accepted: 0, duplicates: 0, receivedMs: 1, leaseUntilMs: 1, policy: 3 }, conflicts: 1 })),
      },
    });
    expect((await conflict.service.ingest(validEnvelope())).body).toEqual({
      error: 'sequence_conflict',
    });
    expect(conflict.alerts.observe).not.toHaveBeenCalled();

    const broken = setup({
      repo: {
        insertBatch: vi.fn(async () => {
          throw Object.assign(new Error('password=secret leaked'), { code: '08006' });
        }),
      },
    });
    const res = await broken.service.ingest(validEnvelope());
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'storage_unavailable' });
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});

describe('ActivityRepository detail and value separation helpers', () => {
  it('moves approved business values out of event detail in structured mode', () => {
    const split = splitApprovedBusinessValues({
      field: 'lead.title',
      value: 'Acme Renewal',
      password: 'never-keep-this-value',
      notes: 'Call the customer at 555-1234',
    });
    expect(split.values).toEqual({ 'lead.title': 'Acme Renewal' });
    expect(split.detail['field']).toBe('lead.title');
    expect(JSON.stringify(split.detail)).not.toContain('Acme Renewal');
    expect(JSON.stringify(split.detail)).not.toContain('555-1234');
    expect(split.detail['password']).toBe('[REDACTED-SECRET]');
  });

  it('extracts dotted, nested and before/after allowlisted values only', () => {
    const direct = splitApprovedBusinessValues({
      'quotation.amount': 1250,
      'invoice.dueDate': '2027-01-15',
      companyName: 'Acme Corp',
    });
    expect(direct.values).toEqual({
      'quotation.amount': 1250,
      'invoice.dueDate': '2027-01-15',
    });
    expect(JSON.stringify(direct.detail)).not.toContain('Acme Corp');

    const nested = splitApprovedBusinessValues({
      lead: { title: 'Office Solar', companyName: 'Himalayan Corp' },
    });
    expect(nested.values).toEqual({
      'lead.title': 'Office Solar',
      'lead.companyName': 'Himalayan Corp',
    });
    expect(nested.detail).toEqual({});

    const changed = splitApprovedBusinessValues({
      field: 'lead.title',
      before: 'Old title',
      after: 'New title',
    });
    expect(changed.values).toEqual({
      'lead.title': { before: 'Old title', after: 'New title' },
    });
    expect(JSON.stringify(changed.detail)).not.toContain('Old title');
  });

  it('scrubs secret shapes inside approved values and hashes canonically', () => {
    const secretish = `Bearer ${['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3OCJ9', 'signaturehere'].join('.')}`;
    const split = splitApprovedBusinessValues({ field: 'lead.title', value: secretish });
    expect(split.values['lead.title']).toBe('[REDACTED-SECRET]');

    expect(hashActivityContent({ b: 1, a: { y: 2, x: 3 } })).toBe(
      hashActivityContent({ a: { x: 3, y: 2 }, b: 1 }),
    );
    expect(hashActivityContent({ a: 1 })).not.toBe(hashActivityContent({ a: 2 }));
  });
});

describe('ActivityRepository maintenance scheduling', () => {
  it('schedules recurring maintenance even when diagnostics capture is off', async () => {
    const config = {
      DIAG_DATABASE_URL: 'postgres://bos_diag_writer@localhost:5432/bos_diag',
      DIAG_ACTIVITY_MODE: 'off',
    } as unknown as AppConfig;
    const repo = new ActivityRepository(config);
    const runMaintenance = vi
      .spyOn(repo, 'runMaintenance')
      .mockResolvedValue({ dropped: 0 });
    repo.onModuleInit();
    try {
      expect(runMaintenance).toHaveBeenCalledOnce();
      expect(
        (repo as unknown as { maintenanceTimer?: NodeJS.Timeout }).maintenanceTimer,
      ).toBeDefined();
    } finally {
      await repo.onModuleDestroy();
    }
    expect(
      (repo as unknown as { maintenanceTimer?: NodeJS.Timeout }).maintenanceTimer,
    ).toBeUndefined();
  });

  it('does not schedule anything without diagnostics credentials', async () => {
    const repo = new ActivityRepository({ DIAG_ACTIVITY_MODE: 'off' } as unknown as AppConfig);
    const runMaintenance = vi.spyOn(repo, 'runMaintenance');
    repo.onModuleInit();
    expect(runMaintenance).not.toHaveBeenCalled();
    await repo.onModuleDestroy();
  });
});
