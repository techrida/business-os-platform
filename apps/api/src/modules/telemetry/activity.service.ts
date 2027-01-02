import { ActivityIngestEnvelopeSchema, type ActivityReceipt } from '@bos/contracts';
import { ACTIVITY_NONCE_TTL_SECONDS, DIAG_NONCE_KEY } from '@bos/contracts/constants';
import { Injectable } from '@nestjs/common';

import { ActivityPolicyService } from './activity-policy.service';
import { ActivityRepository } from './activity.repository';

export interface IngestResponse {
  status: number;
  body: ActivityReceipt | { error: string };
}

const MAX_CLOCK_DRIFT_MS = 60_000;

@Injectable()
export class ActivityService {
  constructor(
    private readonly policy: ActivityPolicyService,
    private readonly repo: ActivityRepository,
  ) {}

  async ingest(rawBody: unknown): Promise<IngestResponse> {
    if (this.policy.envMode === 'off' || !this.repo.isConfigured) {
      return { status: 403, body: { error: 'diagnostics_off' } };
    }

    const parsed = ActivityIngestEnvelopeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return { status: 400, body: { error: 'invalid_envelope' } };
    }
    const envelope = parsed.data;

    if (Math.abs(Date.now() - envelope.sentAtMs) > MAX_CLOCK_DRIFT_MS) {
      return { status: 409, body: { error: 'clock_skew_exceeded' } };
    }

    const redis = this.policy.getRedis();
    if (!redis) {
      return { status: 503, body: { error: 'replay_store_unavailable' } };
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

    const effective = await this.policy.evaluate({
      surface: envelope.surface,
      optIn: envelope.binding.optIn,
      hasAlias: Boolean(envelope.binding.sessionAlias),
    });
    if (effective.mode === 'off') {
      return { status: 403, body: { error: effective.reason } };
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
      return { status: 200, body: receipt };
    } catch {
      return { status: 503, body: { error: 'storage_unavailable' } };
    }
  }
}
