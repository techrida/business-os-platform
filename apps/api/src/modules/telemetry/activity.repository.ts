import { createHash } from 'node:crypto';

import {
  scrubSecretShape,
  type ActivityIngestEnvelope,
  type ActivityReceipt,
  type ServiceFact,
} from '@bos/contracts';
import { ACTIVITY_RETENTION_DAYS } from '@bos/contracts/constants';
import { createDiagPool, type DiagPoolHandle } from '@bos/db';
import { Injectable, OnModuleDestroy } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';

export interface InsertBatchResult {
  receipt: ActivityReceipt;
  conflicts: number;
}

@Injectable()
export class ActivityRepository implements OnModuleDestroy {
  private handle: DiagPoolHandle | undefined;

  constructor(private readonly config: AppConfig) {}

  private getPool(): DiagPoolHandle {
    if (!this.handle) {
      const url = this.config.DIAG_DATABASE_URL;
      if (!url) throw new Error('DIAG_DATABASE_URL is not configured');
      this.handle = createDiagPool(url, 'writer');
    }
    return this.handle;
  }

  get isConfigured(): boolean {
    return Boolean(this.config.DIAG_DATABASE_URL);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.handle) {
      await this.handle.close();
      this.handle = undefined;
    }
  }

  async insertBatch(
    envelope: ActivityIngestEnvelope,
    policyVersion: number,
    leaseUntilMs: number,
  ): Promise<InsertBatchResult> {
    const { pool } = this.getPool();
    const client = await pool.connect();
    const now = new Date();
    const receivedDay = now.toISOString().slice(0, 10);
    const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const metaExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.productionMetadata * 86_400_000,
    );
    const synthExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.syntheticValues * 86_400_000,
    );

    let accepted = 0;
    let duplicates = 0;
    let conflicts = 0;

    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('diag.tenant_id', $1, true)", [
        envelope.binding.tenantId,
      ]);
      await client.query("SELECT set_config('diag.organization_id', $1, true)", [
        envelope.binding.organizationId,
      ]);
      // Transaction-scoped document lock prevents midnight-crossing seq collisions.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${envelope.binding.tenantId}:${envelope.binding.sessionAlias}:${envelope.batch.doc}`,
      ]);

      for (const ev of envelope.batch.events) {
        const scrubbed = scrubSecretShape(ev.detail).value as Record<string, unknown>;
        const canonical = JSON.stringify({
          route: ev.route,
          kind: ev.kind,
          stage: ev.stage,
          action: ev.action ?? null,
          detail: scrubbed,
        });
        const contentHash = createHash('sha256').update(canonical).digest('hex');

        const existing = await client.query<{ content_hash: string | null }>(
          `SELECT content_hash FROM diag.event
           WHERE received_day IN ($1::date, $2::date)
             AND tenant_id = $3::uuid
             AND organization_id = $4::uuid
             AND actor_id = $5::uuid
             AND session_alias = $6::uuid
             AND doc_id = $7::uuid
             AND seq = $8::bigint
             AND source_event_id IS NULL
           LIMIT 1`,
          [
            receivedDay,
            yesterday,
            envelope.binding.tenantId,
            envelope.binding.organizationId,
            envelope.binding.userId,
            envelope.binding.sessionAlias,
            envelope.batch.doc,
            ev.seq,
          ],
        );

        if (existing.rowCount && existing.rowCount > 0) {
          if (existing.rows[0]?.content_hash === contentHash) {
            duplicates += 1;
          } else {
            conflicts += 1;
          }
          continue;
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO diag.event (
             received_day, received_at, occurred_at,
             tenant_id, organization_id, actor_id, org_kind, party_id,
             surface, env, service, build,
             session_alias, tab_id, doc_id, seq,
             action_id, parent_id, request_id,
             route, kind, stage, result, source, duration_ms,
             detail, trusted, content_hash, expires_at
           ) VALUES (
             $1::date, $2::timestamptz, to_timestamp($3::double precision / 1000.0),
             $4::uuid, $5::uuid, $6::uuid, $7, $8::uuid,
             $9, $10, $11, $12,
             $13::uuid, $14::uuid, $15::uuid, $16::bigint,
             $17::uuid, $18::uuid, $19,
             $20, $21, $22, $23, $24, $25,
             $26::jsonb, false, $27, $28::timestamptz
           )
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            receivedDay,
            now.toISOString(),
            ev.wallMs,
            envelope.binding.tenantId,
            envelope.binding.organizationId,
            envelope.binding.userId,
            envelope.binding.orgKind,
            envelope.binding.partyId ?? null,
            envelope.surface,
            envelope.environment,
            envelope.service,
            ev.action ? envelope.batch.build : envelope.webBuild,
            envelope.binding.sessionAlias,
            envelope.batch.tab,
            envelope.batch.doc,
            ev.seq,
            ev.action ?? null,
            ev.parent ?? null,
            ev.request ?? envelope.ingestRequestId,
            ev.route,
            ev.kind,
            ev.stage,
            ev.kind === 'result' && (ev.stage === 'success' || ev.stage === 'failure' || ev.stage === 'unknown')
              ? ev.stage
              : ev.kind === 'error'
                ? 'failure'
                : 'info',
            ev.source ?? null,
            ev.durationMs ?? null,
            JSON.stringify(scrubbed),
            contentHash,
            metaExpiry.toISOString(),
          ],
        );

        const eventId = inserted.rows[0]?.id;
        if (eventId) {
          accepted += 1;
          // Store opted-in non-secret business/synthetic values in the 24h hourly-partitioned table.
          if (
            (envelope.binding.optIn || envelope.binding.mode === 'synthetic') &&
            Object.keys(scrubbed).length > 0
          ) {
            const receivedHour = new Date(
              Math.floor(now.getTime() / 3_600_000) * 3_600_000,
            ).toISOString();
            await client.query(
              `INSERT INTO diag.synthetic_values (event_id, received_hour, tenant_id, organization_id, values_json, expires_at)
               VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5::jsonb, $6::timestamptz)
               ON CONFLICT DO NOTHING`,
              [
                eventId,
                receivedHour,
                envelope.binding.tenantId,
                envelope.binding.organizationId,
                JSON.stringify(scrubbed),
                synthExpiry.toISOString(),
              ],
            );
          }
        } else {
          duplicates += 1;
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    return {
      receipt: {
        batch: envelope.batch.batch,
        accepted,
        duplicates,
        receivedMs: now.getTime(),
        leaseUntilMs,
        policy: policyVersion,
      },
      conflicts,
    };
  }

  async insertServiceFact(fact: ServiceFact): Promise<void> {
    const { pool } = this.getPool();
    const client = await pool.connect();
    const now = new Date();
    const receivedDay = now.toISOString().slice(0, 10);
    const expiry = new Date(now.getTime() + ACTIVITY_RETENTION_DAYS.productionMetadata * 86_400_000);
    const scrubbed = scrubSecretShape(fact.detail).value as Record<string, unknown>;

    try {
      await client.query('BEGIN');
      if (fact.scoped && fact.tenantId && fact.organizationId && fact.actorId) {
        await client.query("SELECT set_config('diag.tenant_id', $1, true)", [fact.tenantId]);
        await client.query("SELECT set_config('diag.organization_id', $1, true)", [
          fact.organizationId,
        ]);
        await client.query(
          `INSERT INTO diag.event (
             received_day, received_at, occurred_at,
             tenant_id, organization_id, actor_id, org_kind, party_id,
             surface, env, service, build,
             source_event_id, action_id, request_id, trace_id, span_id,
             route, kind, stage, result, duration_ms, detail, trusted, expires_at
           ) VALUES (
             $1::date, $2::timestamptz, to_timestamp($3::double precision / 1000.0),
             $4::uuid, $5::uuid, $6::uuid, $7, $8::uuid,
             $9, $10, $11, $12,
             $13::uuid, $14::uuid, $15, $16, $17,
             $18, $19, $20, $21, $22, $23::jsonb, true, $24::timestamptz
           ) ON CONFLICT DO NOTHING`,
          [
            receivedDay,
            now.toISOString(),
            fact.occurredAtMs,
            fact.tenantId,
            fact.organizationId,
            fact.actorId,
            fact.orgKind ?? 'staff',
            fact.partyId ?? null,
            fact.service === 'portal' ? 'portal' : 'api',
            fact.environment,
            fact.service,
            fact.build,
            fact.sourceEventId,
            fact.action ?? null,
            fact.requestId ?? null,
            fact.traceId ?? null,
            fact.spanId ?? null,
            fact.route ?? 'service.unknown',
            fact.kind,
            fact.stage,
            fact.result,
            fact.durationMs ?? null,
            JSON.stringify(scrubbed),
            expiry.toISOString(),
          ],
        );
      } else {
        await client.query("SELECT set_config('diag.allow_ops_write', 'true', true)");
        await client.query(
          `INSERT INTO diag.ops (
             received_day, received_at, env, service, build,
             request_id, kind, stage, reason, detail, expires_at
           ) VALUES ($1::date, $2::timestamptz, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)`,
          [
            receivedDay,
            now.toISOString(),
            fact.environment,
            fact.service,
            fact.build,
            fact.requestId ?? null,
            fact.kind,
            fact.stage,
            fact.result,
            JSON.stringify(scrubbed),
            expiry.toISOString(),
          ],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
