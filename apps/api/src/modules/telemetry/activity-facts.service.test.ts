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
  it('checks consent and retains sanitized operational detail while dropping business values', async () => {
    const { service, fact, insertServiceFact, mget } = setup();
    const errorFact = {
      ...fact,
      sourceEventId: randomUUID(),
      kind: 'error',
      stage: 'action_missing',
      result: 'failure',
      detail: {
        classification: 'stale_deployment_action_missing',
        errorFamily: 'server_action_missing',
        digest: 'abcdef123456',
        trigger: 'next_request_error',
      },
    };
    expect((await service.ingest({ v: 1, facts: [errorFact] }, 'workspace')).status).toBe(200);
    expect(mget).toHaveBeenCalledWith(`t:${fact.tenantId}:diag:consent:${fact.actorId}`);
    expect(insertServiceFact).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: fact.actorId,
        detail: {
          classification: 'stale_deployment_action_missing',
          errorFamily: 'server_action_missing',
          digest: 'abcdef123456',
          trigger: 'next_request_error',
        },
      }),
    );
  });

  it('accepts opted-in and unscoped facts while dropping only opted-out users in a mixed batch', async () => {
    const { service, fact, insertServiceFact, mget } = setup();
    const optedOutActor = randomUUID();
    const optedOutFact = { ...fact, sourceEventId: randomUUID(), actorId: optedOutActor };
    const releaseFact = {
      v: 1,
      environment: 'test',
      service: 'workspace',
      sourceEventId: randomUUID(),
      build: 'v1',
      occurredAtMs: Date.now(),
      scoped: false,
      kind: 'page',
      stage: 'document',
      result: 'info',
      detail: { marker: 'release', releaseMarker: true, webBuild: 'v0.8.12' },
    };
    mget.mockResolvedValueOnce(['1', '0']);
    const res = await service.ingest({ v: 1, facts: [fact, optedOutFact, releaseFact] }, 'workspace');
    expect(res).toEqual({ status: 200, body: { accepted: 2, droppedOptOut: 1 } });
    expect(insertServiceFact).toHaveBeenCalledTimes(2);
    expect(insertServiceFact).toHaveBeenCalledWith(
      expect.objectContaining({ sourceEventId: fact.sourceEventId }),
    );
    expect(insertServiceFact).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceEventId: releaseFact.sourceEventId,
        detail: { marker: 'release', releaseMarker: true, webBuild: 'v0.8.12' },
      }),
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
