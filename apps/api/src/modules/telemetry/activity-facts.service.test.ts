import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { ActivityFactsService } from './activity-facts.service';
import type { ActivityPolicyService } from './activity-policy.service';
import type { ActivityRepository } from './activity.repository';

function setup() {
  const mget = vi.fn(async (...keys: string[]) => keys.map(() => '1'));
  const evaluateService = vi.fn(async () => ({
    mode: 'structured',
    leaseUntilMs: Date.now() + 60_000,
  }));
  const insertServiceFact = vi.fn(async () => undefined);
  const service = new ActivityFactsService(
    {
      envMode: 'structured',
      environment: 'test',
      getRedis: () => ({ mget }),
      evaluateService,
    } as unknown as ActivityPolicyService,
    { isConfigured: true, insertServiceFact } as unknown as ActivityRepository,
  );
  const fact = {
    v: 1,
    environment: 'test',
    service: 'workspace',
    sourceEventId: randomUUID(),
    build: 'v1',
    occurredAtMs: Date.now(),
    scoped: true,
    orgKind: 'staff',
    tenantId: randomUUID(),
    organizationId: randomUUID(),
    actorId: randomUUID(),
    requestId: randomUUID(),
    kind: 'request',
    stage: 'response',
    result: 'success',
    detail: {},
  };
  return { mget, evaluateService, insertServiceFact, service, fact };
}

describe('authenticated service facts', () => {
  it('checks consent and stores a bounded projection', async () => {
    const { service, fact, insertServiceFact, mget } = setup();
    expect((await service.ingest({ v: 1, facts: [fact] }, 'workspace')).status).toBe(200);
    expect(mget).toHaveBeenCalledWith(`t:${fact.tenantId}:diag:consent:${fact.actorId}`);
    expect(insertServiceFact).toHaveBeenCalledWith(
      expect.objectContaining({ detail: {}, actorId: fact.actorId }),
    );
  });
  it('rejects mixed scopes, stale records, opted out accounts and disabled capture before writing', async () => {
    const { service, fact, insertServiceFact, mget, evaluateService } = setup();
    for (const patch of [
      { service: 'portal' },
      { environment: 'prod' },
      { occurredAtMs: 0 },
      { scoped: false },
      { orgKind: 'customer' },
    ]) {
      expect(
        (await service.ingest({ v: 1, facts: [fact, { ...fact, ...patch }] }, 'workspace')).status,
      ).toBeGreaterThanOrEqual(400);
    }
    mget.mockResolvedValueOnce(['0']);
    expect((await service.ingest({ v: 1, facts: [fact] }, 'workspace')).status).toBe(403);
    evaluateService.mockResolvedValueOnce({ mode: 'off', leaseUntilMs: 0 });
    expect((await service.ingest({ v: 1, facts: [fact] }, 'workspace')).status).toBe(403);
    expect(insertServiceFact).not.toHaveBeenCalled();
  });
});
