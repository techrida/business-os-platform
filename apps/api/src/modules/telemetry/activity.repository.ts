import { createHash } from 'node:crypto';

import {
  REDACTED_MARKER,
  scrubSecretShape,
  type ActivityIngestEnvelope,
  type ActivityReceipt,
  type ServiceFact,
} from '@bos/contracts';
import {
  ACTIVITY_RETENTION_DAYS,
  ACTIVITY_SAFE_BUSINESS_FIELDS,
} from '@bos/contracts/constants';
import { createDiagPool, type DiagPoolHandle } from '@bos/db';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';

export interface InsertBatchResult {
  receipt: ActivityReceipt;
  conflicts: number;
}

export const DIAG_MAINTENANCE_INTERVAL_MS = 5 * 60_000;

const APPROVED_BUSINESS_FIELDS: ReadonlySet<string> = new Set(ACTIVITY_SAFE_BUSINESS_FIELDS);
const VALUE_DESCRIPTOR_KEYS = new Set(['value', 'before', 'after', 'previous', 'next']);
const FREE_TEXT_KEY_RE =
  /^(value|before|after|previous|next|title|name|company|companyname|description|notes?|comment|message|address|email|phone|mobile|contact|text|content|body|query|search)$/i;
const SENSITIVE_KEY_RE =
  /(amount|price|total|balance|salary|wage|bank|account|iban|card|pan|cvv|phone|mobile|email|address|postal|zip|ssn|passport|health|medical|dob|birth|contact|notes?|comment|description|title|name|company|body|text|content|query|search|value|before|after|previous|next)/i;
const METADATA_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

type JsonRecord = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lengthBucket(length: number): string {
  if (length === 0) return 'empty';
  if (length <= 8) return '1-8';
  if (length <= 32) return '9-32';
  if (length <= 128) return '33-128';
  return '129+';
}

function degradeString(value: string, key: string): string {
  if (value === REDACTED_MARKER) return value;
  if (value.length === 0) return '';
  if (METADATA_CODE_RE.test(value) && !FREE_TEXT_KEY_RE.test(key)) return value;
  return `[len:${lengthBucket(value.length)}]`;
}

function degradeShape(value: unknown): string {
  if (typeof value === 'string') {
    return value === REDACTED_MARKER ? REDACTED_MARKER : `[len:${lengthBucket(value.length)}]`;
  }
  if (typeof value === 'number') return '[num]';
  if (typeof value === 'boolean') return '[bool]';
  if (value === null || value === undefined) return '[empty]';
  return '[shape]';
}

function degradeDetail(value: unknown, key = ''): unknown {
  if (key && SENSITIVE_KEY_RE.test(key)) {
    return degradeShape(value);
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? degradeString(value, key) : value;
  }
  if (Array.isArray(value)) return value.slice(0, 16).map((item) => degradeDetail(item, key));
  const out: JsonRecord = {};
  for (const [childKey, child] of Object.entries(value as JsonRecord)) {
    out[childKey] = degradeDetail(child, childKey);
  }
  return out;
}

function extractApprovedFromObject(
  obj: JsonRecord,
  prefix: string,
  values: JsonRecord,
  metadata: JsonRecord,
): void {
  const descriptorField =
    typeof obj['field'] === 'string' && APPROVED_BUSINESS_FIELDS.has(obj['field'])
      ? obj['field']
      : null;

  for (const [key, rawValue] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (APPROVED_BUSINESS_FIELDS.has(path)) {
      values[path] = rawValue;
      continue;
    }
    if (descriptorField && VALUE_DESCRIPTOR_KEYS.has(key)) {
      const existing = values[descriptorField];
      if (key === 'value') {
        if (existing === undefined) values[descriptorField] = rawValue;
        else if (isPlainObject(existing)) {
          values[descriptorField] = { ...existing, value: rawValue };
        } else {
          values[descriptorField] = { value: rawValue };
        }
      } else if (existing === undefined) {
        values[descriptorField] = { [key]: rawValue };
      } else if (isPlainObject(existing)) {
        values[descriptorField] = { ...existing, [key]: rawValue };
      } else {
        values[descriptorField] = { value: existing, [key]: rawValue };
      }
      continue;
    }
    if (isPlainObject(rawValue)) {
      const nestedMeta: JsonRecord = {};
      extractApprovedFromObject(rawValue, path, values, nestedMeta);
      if (Object.keys(nestedMeta).length > 0) metadata[key] = nestedMeta;
      continue;
    }
    metadata[key] = rawValue;
  }
}

/**
 * Splits an event detail into approved (allowlisted) business values and sanitized metadata.
 * Approved business values never stay in event.detail; unknown free-text values degrade to a length shape.
 */
export function splitApprovedBusinessValues(rawDetail: unknown): {
  detail: JsonRecord;
  values: JsonRecord;
} {
  const scrubbed = scrubSecretShape(rawDetail ?? {}).value;
  const root = isPlainObject(scrubbed) ? scrubbed : {};
  const values: JsonRecord = {};
  const metadata: JsonRecord = {};
  extractApprovedFromObject(root, '', values, metadata);
  const scrubbedValues = scrubSecretShape(values).value;
  return {
    detail: degradeDetail(metadata) as JsonRecord,
    values: isPlainObject(scrubbedValues) ? scrubbedValues : {},
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as JsonRecord;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
    .join(',')}}`;
}

export function hashActivityContent(content: unknown): string {
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
}

function isPgErrorCode(err: unknown, codes: readonly string[]): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

function isMissingPartitionError(err: unknown): boolean {
  // 23514: no partition found for row; 42P01: undefined table (partition missing).
  return isPgErrorCode(err, ['23514', '42P01']);
}

function receivedDayUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function hourStartUtc(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 3_600_000) * 3_600_000);
}

function hourKeyUtc(date: Date): string {
  return date.toISOString().slice(0, 13);
}

@Injectable()
export class ActivityRepository implements OnModuleInit, OnModuleDestroy {
  private handle: DiagPoolHandle | undefined;
  private maintenanceTimer: ReturnType<typeof setInterval> | undefined;
  private ensuredDay: string | undefined;
  private ensuredHour: string | undefined;
  private maintenanceRun: Promise<unknown> | undefined;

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

  /** Recurring partition provisioning/retirement runs even while diagnostics capture is off. */
  onModuleInit(): void {
    if (!this.isConfigured) return;
    const tick = () => {
      if (this.maintenanceTimer === undefined) return;
      this.maintenanceRun = this.runMaintenance().catch(() => undefined);
    };
    this.maintenanceTimer = setInterval(tick, DIAG_MAINTENANCE_INTERVAL_MS);
    this.maintenanceTimer.unref?.();
    this.maintenanceRun = this.runMaintenance().catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = undefined;
    }
    await this.maintenanceRun?.catch(() => undefined);
    if (this.handle) {
      await this.handle.close();
      this.handle = undefined;
    }
  }

  async runMaintenance(): Promise<{ dropped: number }> {
    if (!this.isConfigured) return { dropped: 0 };
    const { pool } = this.getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('lock_timeout', '5000ms', true)");
      await client.query(`
        SELECT diag.ensure_day_partition(((now() AT TIME ZONE 'UTC')::date + offset_days))
        FROM generate_series(-1, 2) AS offset_days
      `);
      await client.query(`
        SELECT diag.ensure_hour_partition(
          date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(hours => h)
        )
        FROM generate_series(-1, 24) AS h
      `);
      const dropped = await client.query<{ dropped: string }>(
        'SELECT diag.retire_expired_partitions()::text AS dropped',
      );
      await client.query('COMMIT');
      const now = new Date();
      this.ensuredDay = receivedDayUtc(now);
      this.ensuredHour = hourKeyUtc(now);
      return { dropped: Number(dropped.rows[0]?.dropped ?? 0) };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async setScopedContext(
    client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
    scope: {
      tenantId: string;
      organizationId: string;
      partyId?: string | undefined;
      allowPortal: boolean;
    },
  ): Promise<void> {
    await client.query(
      `SELECT set_config('diag.tenant_id', $1, true),
              set_config('diag.organization_id', $2, true),
              set_config('diag.party_id', $3, true),
              set_config('diag.allow_portal', $4, true),
              set_config('diag.allow_values', 'true', true),
              set_config('diag.actor_id', $5, true)`,
      [
        scope.tenantId,
        scope.organizationId,
        scope.partyId ?? '',
        scope.allowPortal ? 'true' : 'false',
        '',
      ],
    );
  }

  private async ensureHotPartitions(
    client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
    now: Date,
  ): Promise<{ day: string; hour: string }> {
    const day = receivedDayUtc(now);
    const yesterday = receivedDayUtc(new Date(now.getTime() - 86_400_000));
    const hour = hourKeyUtc(now);
    if (this.ensuredDay !== day) {
      await client.query('SELECT diag.ensure_day_partition($1::date)', [yesterday]);
      await client.query('SELECT diag.ensure_day_partition($1::date)', [day]);
    }
    if (this.ensuredHour !== hour) {
      await client.query('SELECT diag.ensure_hour_partition($1::timestamptz)', [
        hourStartUtc(now).toISOString(),
      ]);
    }
    return { day, hour };
  }

  async insertBatch(
    envelope: ActivityIngestEnvelope,
    policyVersion: number,
    leaseUntilMs: number,
  ): Promise<InsertBatchResult> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.insertBatchOnce(envelope, policyVersion, leaseUntilMs);
      } catch (err) {
        if (attempt === 0 && isMissingPartitionError(err)) {
          this.ensuredDay = undefined;
          this.ensuredHour = undefined;
          await this.runMaintenance().catch(() => undefined);
          continue;
        }
        throw err;
      }
    }
    throw new Error('diagnostics batch insert retry exhausted');
  }

  private async insertBatchOnce(
    envelope: ActivityIngestEnvelope,
    policyVersion: number,
    leaseUntilMs: number,
  ): Promise<InsertBatchResult> {
    const { pool } = this.getPool();
    const client = await pool.connect();
    const now = new Date();
    const receivedDay = receivedDayUtc(now);
    const yesterday = receivedDayUtc(new Date(now.getTime() - 86_400_000));
    const receivedHour = hourStartUtc(now);
    const metaExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.productionMetadata * 86_400_000,
    );
    const synthExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.syntheticValues * 86_400_000,
    );
    const valuesAllowed =
      envelope.binding.optIn || envelope.binding.mode === 'synthetic';
    const tenantId = envelope.binding.tenantId;
    const organizationId = envelope.binding.organizationId;
    const actorId = envelope.binding.userId;
    const sessionAlias = envelope.binding.sessionAlias;
    const docId = envelope.batch.doc;

    let accepted = 0;
    let duplicates = 0;
    let conflicts = 0;
    let originalReceivedAt: Date | undefined;
    let hotPartitionKeys: { day: string; hour: string } | undefined;

    try {
      await client.query('BEGIN');
      await this.setScopedContext(client, {
        tenantId,
        organizationId,
        partyId: envelope.binding.partyId,
        allowPortal: envelope.surface === 'portal',
      });
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `bos:diag:doc:${tenantId}:${organizationId}:${actorId}:${sessionAlias}:${docId}`,
      ]);

      hotPartitionKeys = await this.ensureHotPartitions(client, now);

      const prepared = envelope.batch.events.map((ev) => {
        const split = splitApprovedBusinessValues(ev.detail);
        const contentHash = hashActivityContent({
          seq: ev.seq,
          wallMs: ev.wallMs,
          monoMs: ev.monoMs,
          route: ev.route,
          kind: ev.kind,
          stage: ev.stage,
          action: ev.action ?? null,
          parent: ev.parent ?? null,
          control: ev.control ?? null,
          source: ev.source ?? null,
          request: ev.request ?? null,
          form: ev.form ?? null,
          durationMs: ev.durationMs ?? null,
          detail: split.detail,
          values: split.values,
          build: ev.action ? envelope.batch.build : envelope.webBuild,
        });
        return { ev, detail: split.detail, values: split.values, contentHash };
      });

      // Intra-batch duplicate seq detection + pre-check existing rows before any insert.
      const seenSeq = new Map<number, string>();
      const duplicateSeqs = new Set<number>();
      for (const item of prepared) {
        const priorHash = seenSeq.get(item.ev.seq);
        if (priorHash !== undefined) {
          if (priorHash === item.contentHash) {
            duplicateSeqs.add(item.ev.seq);
            continue;
          }
          conflicts += 1;
          break;
        }
        seenSeq.set(item.ev.seq, item.contentHash);
      }

      const duplicateExistingSeqs = new Set<number>();
      if (conflicts === 0) {
        for (const item of prepared) {
          if (duplicateSeqs.has(item.ev.seq)) continue;
          const existing = await client.query<{ content_hash: string | null; received_at: Date }>(
            `SELECT content_hash, received_at FROM diag.event
             WHERE received_day IN ($1::date, $2::date)
               AND tenant_id = $3::uuid
               AND organization_id = $4::uuid
               AND actor_id = $5::uuid
               AND session_alias = $6::uuid
               AND doc_id = $7::uuid
               AND seq = $8::bigint
               AND source_event_id IS NULL
             ORDER BY received_day DESC
             LIMIT 1`,
            [
              receivedDay,
              yesterday,
              tenantId,
              organizationId,
              actorId,
              sessionAlias,
              docId,
              item.ev.seq,
            ],
          );
          const row = existing.rows[0];
          if (row) {
            if (row.content_hash === item.contentHash) {
              duplicates += 1;
              duplicateExistingSeqs.add(item.ev.seq);
              if (!originalReceivedAt || row.received_at > originalReceivedAt) {
                originalReceivedAt = row.received_at;
              }
            } else {
              conflicts += 1;
              break;
            }
          }
        }
      }

      if (conflicts > 0) {
        // Atomic rejection: nothing from a conflicting batch may commit.
        await client.query('ROLLBACK');
        return {
          receipt: {
            batch: envelope.batch.batch,
            accepted: 0,
            duplicates: 0,
            receivedMs: now.getTime(),
            leaseUntilMs,
            policy: policyVersion,
          },
          conflicts,
        };
      }

      for (const item of prepared) {
        const { ev } = item;
        if (duplicateSeqs.has(ev.seq)) {
          duplicates += 1;
          continue;
        }
        if (duplicateExistingSeqs.has(ev.seq)) continue;
        const result = computeEventResult(ev);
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
            tenantId,
            organizationId,
            actorId,
            envelope.binding.orgKind,
            envelope.binding.partyId ?? null,
            envelope.surface,
            envelope.environment,
            envelope.service,
            ev.action ? envelope.batch.build : envelope.webBuild,
            sessionAlias,
            envelope.batch.tab,
            docId,
            ev.seq,
            ev.action ?? null,
            ev.parent ?? null,
            ev.request ?? envelope.ingestRequestId,
            ev.route,
            ev.kind,
            ev.stage,
            result,
            ev.source ?? null,
            ev.durationMs ?? null,
            JSON.stringify(item.detail),
            item.contentHash,
            metaExpiry.toISOString(),
          ],
        );

        const eventId = inserted.rows[0]?.id;
        if (eventId) {
          accepted += 1;
          if (valuesAllowed && Object.keys(item.values).length > 0) {
            await client.query(
              `INSERT INTO diag.synthetic_values (
                 event_id, received_hour, tenant_id, organization_id, values_json, expires_at
               ) VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5::jsonb, $6::timestamptz)
               ON CONFLICT DO NOTHING`,
              [
                eventId,
                receivedHour.toISOString(),
                tenantId,
                organizationId,
                JSON.stringify(item.values),
                synthExpiry.toISOString(),
              ],
            );
          }
        } else {
          const raced = await client.query<{ content_hash: string | null; received_at: Date }>(
            `SELECT content_hash, received_at FROM diag.event
             WHERE received_day IN ($1::date, $2::date)
               AND tenant_id = $3::uuid
               AND organization_id = $4::uuid
               AND actor_id = $5::uuid
               AND session_alias = $6::uuid
               AND doc_id = $7::uuid
               AND seq = $8::bigint
               AND source_event_id IS NULL
             ORDER BY received_day DESC
             LIMIT 1`,
            [receivedDay, yesterday, tenantId, organizationId, actorId, sessionAlias, docId, ev.seq],
          );
          const row = raced.rows[0];
          if (row && row.content_hash === item.contentHash) {
            duplicates += 1;
            if (!originalReceivedAt || row.received_at > originalReceivedAt) {
              originalReceivedAt = row.received_at;
            }
          } else {
            conflicts += 1;
            break;
          }
        }
      }

      if (conflicts > 0) {
        await client.query('ROLLBACK');
        return {
          receipt: {
            batch: envelope.batch.batch,
            accepted: 0,
            duplicates: 0,
            receivedMs: now.getTime(),
            leaseUntilMs,
            policy: policyVersion,
          },
          conflicts,
        };
      }

      await client.query('COMMIT');
      if (hotPartitionKeys) {
        this.ensuredDay = hotPartitionKeys.day;
        this.ensuredHour = hotPartitionKeys.hour;
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    const receivedMs =
      accepted === 0 && duplicates > 0 && originalReceivedAt
        ? originalReceivedAt.getTime()
        : now.getTime();
    return {
      receipt: {
        batch: envelope.batch.batch,
        accepted,
        duplicates,
        receivedMs,
        leaseUntilMs,
        policy: policyVersion,
      },
      conflicts: 0,
    };
  }

  async insertServiceFact(fact: ServiceFact): Promise<void> {
    if (fact.scoped) {
      if (!fact.tenantId || !fact.organizationId || !fact.actorId) {
        throw new Error('Scoped diagnostics service fact is missing tenant scope');
      }
      if (fact.service === 'portal' && (!fact.partyId || (fact.orgKind !== 'customer' && fact.orgKind !== 'vendor'))) {
        throw new Error('Scoped portal diagnostics service fact requires party binding');
      }
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.insertServiceFactOnce(fact);
        return;
      } catch (err) {
        if (attempt === 0 && isMissingPartitionError(err)) {
          this.ensuredDay = undefined;
          this.ensuredHour = undefined;
          await this.runMaintenance().catch(() => undefined);
          continue;
        }
        throw err;
      }
    }
  }

  private async insertServiceFactOnce(fact: ServiceFact): Promise<void> {
    const { pool } = this.getPool();
    const client = await pool.connect();
    const now = new Date();
    const receivedDay = receivedDayUtc(now);
    const yesterday = receivedDayUtc(new Date(now.getTime() - 86_400_000));
    const receivedHour = hourStartUtc(now);
    const metaExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.productionMetadata * 86_400_000,
    );
    const synthExpiry = new Date(
      now.getTime() + ACTIVITY_RETENTION_DAYS.syntheticValues * 86_400_000,
    );
    const split = splitApprovedBusinessValues(fact.detail);
    const contentHash = hashActivityContent({
      sourceEventId: fact.sourceEventId,
      environment: fact.environment,
      service: fact.service,
      build: fact.build,
      occurredAtMs: fact.occurredAtMs,
      scoped: fact.scoped,
      tenantId: fact.tenantId ?? null,
      organizationId: fact.organizationId ?? null,
      actorId: fact.actorId ?? null,
      orgKind: fact.orgKind ?? null,
      partyId: fact.partyId ?? null,
      requestId: fact.requestId ?? null,
      traceId: fact.traceId ?? null,
      spanId: fact.spanId ?? null,
      action: fact.action ?? null,
      route: fact.route ?? null,
      kind: fact.kind,
      stage: fact.stage,
      result: fact.result,
      durationMs: fact.durationMs ?? null,
      detail: split.detail,
      values: split.values,
    });
    let hotPartitionKeys: { day: string; hour: string } | undefined;
    let insertedValuesForEventId: string | undefined;

    try {
      await client.query('BEGIN');
      if (fact.scoped && fact.tenantId && fact.organizationId && fact.actorId) {
        await this.setScopedContext(client, {
          tenantId: fact.tenantId,
          organizationId: fact.organizationId,
          partyId: fact.partyId,
          allowPortal: fact.service === 'portal',
        });
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `bos:diag:svc:${fact.tenantId}:${fact.service}:${fact.sourceEventId}`,
        ]);
        hotPartitionKeys = await this.ensureHotPartitions(client, now);
        const existing = await client.query<{ content_hash: string | null }>(
          `SELECT content_hash FROM diag.event
           WHERE received_day IN ($1::date, $2::date)
             AND tenant_id = $3::uuid
             AND service = $4
             AND source_event_id = $5::uuid
           ORDER BY received_day DESC
           LIMIT 1`,
          [receivedDay, yesterday, fact.tenantId, fact.service, fact.sourceEventId],
        );
        const row = existing.rows[0];
        if (row) {
          if (row.content_hash === contentHash) {
            await client.query('COMMIT');
            return;
          }
          throw new Error('Diagnostics service fact conflict: differing content for sourceEventId');
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO diag.event (
             received_day, received_at, occurred_at,
             tenant_id, organization_id, actor_id, org_kind, party_id,
             surface, env, service, build,
             source_event_id, action_id, request_id, trace_id, span_id,
             route, kind, stage, result, duration_ms, detail, trusted, content_hash, expires_at
           ) VALUES (
             $1::date, $2::timestamptz, to_timestamp($3::double precision / 1000.0),
             $4::uuid, $5::uuid, $6::uuid, $7, $8::uuid,
             $9, $10, $11, $12,
             $13::uuid, $14::uuid, $15, $16, $17,
             $18, $19, $20, $21, $22, $23::jsonb, true, $24, $25::timestamptz
           ) ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            receivedDay,
            now.toISOString(),
            fact.occurredAtMs,
            fact.tenantId,
            fact.organizationId,
            fact.actorId,
            fact.orgKind ?? 'staff',
            fact.partyId ?? null,
            fact.service,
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
            JSON.stringify(split.detail),
            contentHash,
            metaExpiry.toISOString(),
          ],
        );
        const eventId = inserted.rows[0]?.id;
        if (!eventId) {
          const raced = await client.query<{ content_hash: string | null }>(
            `SELECT content_hash FROM diag.event
             WHERE received_day IN ($1::date, $2::date)
               AND tenant_id = $3::uuid
               AND service = $4
               AND source_event_id = $5::uuid
             ORDER BY received_day DESC
             LIMIT 1`,
            [receivedDay, yesterday, fact.tenantId, fact.service, fact.sourceEventId],
          );
          const rowAfter = raced.rows[0];
          if (rowAfter && rowAfter.content_hash === contentHash) {
            await client.query('COMMIT');
            return;
          }
          throw new Error('Diagnostics service fact conflict: differing content for sourceEventId');
        }
        insertedValuesForEventId = eventId;
      } else {
        await client.query("SELECT set_config('diag.allow_ops_write', 'true', true)");
        hotPartitionKeys = await this.ensureHotPartitions(client, now);
        await client.query(
          `INSERT INTO diag.ops (
             received_day, received_at, env, service, build,
             request_id, kind, stage, reason, detail, expires_at,
             source_event_id, content_hash
           ) VALUES (
             $1::date, $2::timestamptz, $3, $4, $5,
             $6, $7, $8, $9, $10::jsonb, $11::timestamptz,
             $12::uuid, $13
           )
           ON CONFLICT DO NOTHING`,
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
            JSON.stringify(split.detail),
            metaExpiry.toISOString(),
            fact.sourceEventId,
            contentHash,
          ],
        );
      }

      if (
        insertedValuesForEventId &&
        fact.scoped &&
        fact.tenantId &&
        fact.organizationId &&
        Object.keys(split.values).length > 0
      ) {
        await client.query(
          `INSERT INTO diag.synthetic_values (
             event_id, received_hour, tenant_id, organization_id, values_json, expires_at
           ) VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5::jsonb, $6::timestamptz)
           ON CONFLICT DO NOTHING`,
          [
            insertedValuesForEventId,
            receivedHour.toISOString(),
            fact.tenantId,
            fact.organizationId,
            JSON.stringify(split.values),
            synthExpiry.toISOString(),
          ],
        );
      }

      await client.query('COMMIT');
      if (hotPartitionKeys) {
        this.ensuredDay = hotPartitionKeys.day;
        this.ensuredHour = hotPartitionKeys.hour;
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

function computeEventResult(
  ev: ActivityIngestEnvelope['batch']['events'][number],
): 'success' | 'failure' | 'unknown' | 'info' {
  if (
    ev.kind === 'result' &&
    (ev.stage === 'success' || ev.stage === 'failure' || ev.stage === 'unknown')
  ) {
    return ev.stage;
  }
  if (ev.kind === 'error') return 'failure';
  return 'info';
}
