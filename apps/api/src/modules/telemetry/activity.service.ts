import { performance } from 'node:perf_hooks';

import { ActivityIngestEnvelopeSchema, type ActivityReceipt } from '@bos/contracts';
import {
  ACTIVITY_NONCE_TTL_SECONDS,
  DIAG_NONCE_KEY,
  type ActivityMode,
} from '@bos/contracts/constants';
import { Injectable, Optional } from '@nestjs/common';

import { DiagAlertsService } from './activity-alerts.service';
import { ActivityPolicyService } from './activity-policy.service';
import { ActivityRepository } from './activity.repository';

export interface IngestResponse {
  status: number;
  body: ActivityReceipt | { error: string };
}

const MAX_CLOCK_DRIFT_MS = 60_000;
const MAX_DEVICE_PAST_SKEW_MS = 5 * 60_000;
const MAX_EVENT_AGE_MS = 15 * 60_000;
const MODE_RANK: Readonly<Record<ActivityMode, number>> = {
  off: 0,
  structured: 1,
  synthetic: 2,
};

function consentKey(tenantId: string, userId: string): string {
  return `t:${tenantId}:diag:consent:${userId}`;
}

@Injectable()
export class ActivityService {
  constructor(
    private readonly policy: ActivityPolicyService,
    private readonly repo: ActivityRepository,
    @Optional() private readonly alerts?: DiagAlertsService,
  ) {}

  async ingest(rawBody: unknown, trustedService?: string): Promise<IngestResponse> {
    const startedAt = performance.now();
    if (this.policy.envMode === 'off' || !this.repo.isConfigured) {
      return { status: 403, body: { error: 'diagnostics_off' } };
    }

    const parsed = ActivityIngestEnvelopeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return { status: 400, body: { error: 'invalid_envelope' } };
    }
    const envelope = parsed.data;

    if (trustedService !== undefined && envelope.service !== trustedService) {
      return { status: 403, body: { error: 'service_mismatch' } };
    }
    if (envelope.service !== envelope.surface) {
      return { status: 403, body: { error: 'service_surface_mismatch' } };
    }
    if (envelope.environment !== this.policy.environment) {
      return { status: 409, body: { error: 'environment_mismatch' } };
    }
    if (
      envelope.surface === 'workspace' &&
      (envelope.binding.orgKind !== 'staff' || Boolean(envelope.binding.partyId))
    ) {
      return { status: 403, body: { error: 'invalid_binding' } };
    }
    if (
      envelope.surface === 'portal' &&
      (envelope.binding.orgKind === 'staff' || !envelope.binding.partyId)
    ) {
      return { status: 403, body: { error: 'invalid_binding' } };
    }
    if (envelope.batch.sessionAlias !== envelope.binding.sessionAlias) {
      return { status: 409, body: { error: 'alias_mismatch' } };
    }

    const nowMs = Date.now();
    if (
      Math.abs(nowMs - envelope.sentAtMs) > MAX_CLOCK_DRIFT_MS ||
      envelope.batch.sentMs > nowMs + MAX_CLOCK_DRIFT_MS ||
      envelope.batch.sentMs < nowMs - MAX_DEVICE_PAST_SKEW_MS ||
      envelope.batch.events.some(
        (ev) => ev.wallMs > nowMs + MAX_CLOCK_DRIFT_MS || ev.wallMs < nowMs - MAX_EVENT_AGE_MS,
      )
    ) {
      return { status: 409, body: { error: 'clock_skew_exceeded' } };
    }

    const effective = await this.policy.evaluate({
      surface: envelope.surface,
      optIn: envelope.binding.optIn,
      hasAlias: Boolean(envelope.binding.sessionAlias),
    });
    if (effective.mode === 'off') {
      return { status: 403, body: { error: effective.reason } };
    }
    if (envelope.batch.policy !== effective.policy) {
      return { status: 409, body: { error: 'policy_mismatch' } };
    }
    if (MODE_RANK[envelope.binding.mode] > MODE_RANK[effective.mode]) {
      return { status: 403, body: { error: 'mode_mismatch' } };
    }

    const redis = this.policy.getRedis();
    if (!redis) {
      return { status: 503, body: { error: 'replay_store_unavailable' } };
    }
    try {
      const consent = await redis.get(
        consentKey(envelope.binding.tenantId, envelope.binding.userId),
      );
      if (consent !== '1') {
        return { status: 403, body: { error: 'opt_out' } };
      }
    } catch {
      return { status: 503, body: { error: 'consent_unavailable' } };
    }

    try {
      const ok = await redis.set(
        DIAG_NONCE_KEY(envelope.service, envelope.nonce),
        '1',
        'EX',
        ACTIVITY_NONCE_TTL_SECONDS,
        'NX',
      );
      if (ok !== 'OK') {
        return { status: 409, body: { error: 'replay_detected' } };
      }
    } catch {
      return { status: 503, body: { error: 'replay_store_unavailable' } };
    }

    try {
      const { receipt, conflicts } = await this.repo.insertBatch(
        envelope,
        effective.policy,
        effective.leaseUntilMs,
      );
      if (conflicts > 0) {
        return { status: 409, body: { error: 'sequence_conflict' } };
      }
      const shouldObserve =
        receipt.accepted > 0 ||
        (receipt.duplicates === 0 && envelope.batch.lost.length > 0);
      if (shouldObserve && this.alerts) {
        const elapsedMs = performance.now() - startedAt;
        try {
          await Promise.resolve(this.alerts.observe(envelope, receipt, elapsedMs));
        } catch {
          // Alert observation must never fail an accepted ingest.
        }
      }
      return { status: 200, body: receipt };
    } catch {
      return { status: 503, body: { error: 'storage_unavailable' } };
    }
  }
}
