import { ServiceFactSchema, type ServiceFact } from '@bos/contracts';
import { ACTIVITY_SERVICE_FLUSH_BATCH, type ActivitySurface } from '@bos/contracts/constants';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { ActivityPolicyService } from './activity-policy.service';
import { ActivityRepository } from './activity.repository';

const payloadSchema = z
  .object({
    v: z.literal(1),
    facts: z.array(ServiceFactSchema).min(1).max(ACTIVITY_SERVICE_FLUSH_BATCH),
  })
  .strict();

function validScope(fact: ServiceFact, surface: ActivitySurface): boolean {
  if (!fact.scoped) {
    return (
      !fact.actorId &&
      !fact.tenantId &&
      !fact.organizationId &&
      !fact.partyId &&
      !fact.orgKind &&
      (fact.kind === 'error' || (fact.kind === 'page' && fact.stage === 'document'))
    );
  }
  if (!fact.actorId || !fact.tenantId || !fact.organizationId || !fact.requestId) return false;
  return surface === 'workspace'
    ? fact.orgKind === 'staff' && !fact.partyId
    : (fact.orgKind === 'customer' || fact.orgKind === 'vendor') && Boolean(fact.partyId);
}

/** Service identity comes exclusively from the verified client certificate. */
@Injectable()
export class ActivityFactsService {
  constructor(
    private readonly policy: ActivityPolicyService,
    private readonly repo: ActivityRepository,
  ) {}

  async ingest(raw: unknown, surface: ActivitySurface) {
    const reject = (status: number, error: string) => ({ status, body: { error } });
    if (this.policy.envMode === 'off' || !this.repo.isConfigured)
      return reject(403, 'diagnostics_off');
    const parsed = payloadSchema.safeParse(raw);
    if (!parsed.success) return reject(400, 'invalid_facts');
    const { facts } = parsed.data;
    const now = Date.now();
    if (
      facts.some(
        (fact) =>
          fact.service !== surface ||
          fact.environment !== this.policy.environment ||
          !validScope(fact, surface) ||
          Math.abs(now - fact.occurredAtMs) > 60_000,
      )
    )
      return reject(403, 'invalid_service_scope');
    try {
      const active = await this.policy.evaluateService(surface);
      if (active.mode === 'off') return reject(403, 'diagnostics_off');
      // The certificate authenticates the producer, not an account preference.
      const scoped = facts.filter((fact) => fact.scoped);
      if (scoped.length) {
        const store = this.policy.getRedis();
        if (!store) return reject(503, 'preference_unavailable');
        const keys = [
          ...new Set(
            scoped.map((fact) => `t:${fact.tenantId}:diag:consent:${fact.actorId}`),
          ),
        ];
        const consents = await store.mget(...keys);
        if (consents.length !== keys.length || consents.some((value) => value !== '1'))
          return reject(403, 'preference_unavailable');
      }
      for (const fact of facts) {
        if (Date.now() >= active.leaseUntilMs) return reject(403, 'lease_expired');
        // Facts never carry business field values. Retain only a fixed projection.
        await this.repo.insertServiceFact({ ...fact, detail: {} });
      }
      return { status: 200, body: { accepted: facts.length } };
    } catch {
      return reject(503, 'storage_unavailable');
    }
  }
}
