import { createHash, randomUUID } from 'node:crypto';

import {
  scrubSecretShape,
  type AccessScope,
  type ActivityRecord,
  type ActivitySearchQuery,
  type ActivitySearchResponse,
  type OrgKind,
  type Permission,
} from '@bos/contracts';
import {
  ACTIVITY_EXPORT_MAX_BYTES,
  ACTIVITY_EXPORT_MAX_ROWS,
  ACTIVITY_QUERY_MAX_WINDOW_MS,
} from '@bos/contracts/constants';
import { createDiagPool, type DiagPoolHandle } from '@bos/db';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { liveGrantsOf, type LiveGrantDeps } from '../../platform/authz/live-grants';
import { RoleCache } from '../../platform/authz/role-cache';
import { AppConfig } from '../../platform/config/config';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type Actor } from '../../platform/db/tx';
import { SqlUsersStore } from '../../platform/users/users.store';
import { ActivityPolicyService } from './activity-policy.service';

export const DIAGNOSTICS_EXPORT_TOO_LARGE =
  'The export is too large (limit 5,000 rows or 5 MiB). Narrow the filters and try again.';

const CURSOR_MAX_AGE_MS = 15 * 60_000;

export interface DiagnosticsViewerScope {
  tenantId: string;
  organizationId: string;
  orgKind?: OrgKind;
  partyId?: string | null;
  userId: string;
  /** ZITADEL subject of the human operator, matched against the deployment allowlist. */
  subject: string;
  actor: Actor;
}

/** Live grants resolved on this request; never taken from the sign-in token or the request body. */
export interface DiagnosticsAccess {
  tenantId: string;
  organizationId: string;
  userId: string;
  subject: string;
  actor: Actor;
  orgKind: OrgKind;
  partyId: string | null;
  allowPortal: boolean;
  hasValuesPermission: boolean;
  /** True only after the controller verified a recent step-up proof. */
  valuesAuthorized: boolean;
  grants: ReadonlyMap<Permission, AccessScope>;
}

export interface DiagnosticsAuditEntry {
  action: string;
  reason: string;
  metaAction?: string;
  count?: number;
  queryRef?: string;
}

export interface DiagnosticsDetailQuery {
  eventId: string;
  receivedDay: string;
}

interface CursorPosition {
  receivedAt: string;
  id: string;
}

interface CursorPayload {
  v: 1;
  t: string;
  i: string;
  a: string;
  f: string;
  e: number;
}

interface ActivityRow {
  id: string;
  received_day: string;
  received_at: Date;
  occurred_at: Date;
  surface: string;
  service: string;
  build: string;
  route: string;
  kind: string;
  stage: string;
  result: string;
  source: string | null;
  seq: string | null;
  doc_id: string | null;
  tab_id: string | null;
  session_alias: string | null;
  action_id: string | null;
  request_id: string | null;
  trace_id: string | null;
  duration_ms: number | null;
  detail: unknown;
  trusted: boolean;
}

const forbidden = (reason: 'no_permission' | 'inactive_user'): ForbiddenException =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

/** Stable fingerprint of the non-cursor filters, so a cursor cannot be replayed under another query. */
function filterFingerprint(query: ActivitySearchQuery): string {
  const filter = {
    fromMs: query.fromMs,
    toMs: query.toMs,
    surface: query.surface ?? null,
    release: query.release ?? null,
    kind: query.kind ?? null,
    result: query.result ?? null,
    route: query.route ?? null,
    actorId: query.actorId ?? null,
    sessionAlias: query.sessionAlias ?? null,
    tabId: query.tabId ?? null,
    requestId: query.requestId ?? null,
    traceId: query.traceId ?? null,
    actionId: query.actionId ?? null,
    partyId: query.partyId ?? null,
  };
  return createHash('sha256').update(JSON.stringify(filter)).digest('base64url');
}

function encodeCursor(
  userId: string,
  query: ActivitySearchQuery,
  receivedAt: string,
  id: string,
  nowMs: number,
): string {
  const payload: CursorPayload = {
    v: 1,
    t: receivedAt,
    i: id,
    a: userId,
    f: filterFingerprint(query),
    e: nowMs + CURSOR_MAX_AGE_MS,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(
  cursor: string,
  userId: string,
  query: ActivitySearchQuery,
  nowMs: number,
): CursorPosition {
  let parsed: Partial<CursorPayload>;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorPayload>;
  } catch {
    throw new BadRequestException('Invalid or expired cursor');
  }
  if (
    parsed.v !== 1 ||
    typeof parsed.t !== 'string' ||
    typeof parsed.i !== 'string' ||
    typeof parsed.a !== 'string' ||
    typeof parsed.f !== 'string' ||
    typeof parsed.e !== 'number' ||
    !Number.isFinite(parsed.e) ||
    parsed.a !== userId ||
    parsed.f !== filterFingerprint(query) ||
    parsed.e <= nowMs ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.i) ||
    Number.isNaN(Date.parse(parsed.t))
  ) {
    throw new BadRequestException('Invalid or expired cursor');
  }
  return { receivedAt: parsed.t, id: parsed.i };
}

@Injectable()
export class ActivityQueryService implements OnModuleDestroy {
  private handle: DiagPoolHandle | undefined;
  private readonly auditService: AuditService | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly policy: ActivityPolicyService,
    @Optional()
    @Inject(DB)
    private readonly db?: Db,
    @Optional()
    private readonly roleCache?: RoleCache,
  ) {
    this.auditService = db ? new AuditService(db) : undefined;
  }

  /** Audit writer; undefined when the business database is unavailable (callers fail closed). */
  private get audit(): AuditService {
    if (!this.auditService) {
      throw new ServiceUnavailableException('Diagnostics access audit unavailable');
    }
    return this.auditService;
  }

  private getPool(): DiagPoolHandle {
    if (!this.handle) {
      const url = this.config.DIAG_DATABASE_URL;
      if (!url) throw new ServiceUnavailableException('Diagnostics store is not configured');
      this.handle = createDiagPool(url, 'reader');
    }
    return this.handle;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.handle) {
      await this.handle.close();
      this.handle = undefined;
    }
  }

  /** Deployment allowlist check. The subject is the ZITADEL `sub`, never the internal user id. */
  assertOperator(subject: string): void {
    if (!this.policy.isAuthorizedOperator(subject)) {
      throw new ForbiddenException('Operator is not enrolled in DIAG_OPERATOR_SUBS');
    }
  }

  private liveDeps(): LiveGrantDeps {
    if (!this.db || !this.roleCache) {
      throw new ServiceUnavailableException('Diagnostics access check unavailable');
    }
    return { users: new SqlUsersStore(this.db), grants: this.roleCache };
  }

  /**
   * Re-reads the caller's CURRENT roles and grants from the business database for this access.
   * Machine and non-staff actors are refused (these routes are human-only).
   */
  async authorize(
    scope: DiagnosticsViewerScope,
    permission: Permission,
  ): Promise<DiagnosticsAccess> {
    if (scope.actor.kind !== 'user') throw forbidden('no_permission');
    if (scope.orgKind !== undefined && scope.orgKind !== 'staff') throw forbidden('no_permission');
    this.assertOperator(scope.subject);
    const db = this.db;
    if (!db) throw new ServiceUnavailableException('Diagnostics access check unavailable');
    const deps = this.liveDeps();
    const txScope = { tenantId: scope.tenantId, organizationId: scope.organizationId };
    let live: Awaited<ReturnType<typeof liveGrantsOf>>;
    try {
      live = await withTx(
        db,
        txScope,
        scope.actor,
        (tx) => liveGrantsOf(tx, deps, txScope, scope.userId),
        READ_ONLY,
      );
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      throw new ServiceUnavailableException('Diagnostics access check unavailable');
    }
    if (live.status === null) throw forbidden('no_permission');
    if (live.status !== 'active') throw forbidden('inactive_user');
    if (!live.grants.has(permission)) throw forbidden('no_permission');
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      userId: scope.userId,
      subject: scope.subject,
      actor: scope.actor,
      orgKind: scope.orgKind ?? 'staff',
      partyId: scope.partyId ?? null,
      allowPortal: live.grants.has('diagnostics.portal.read'),
      hasValuesPermission: live.grants.has('diagnostics.values.read'),
      valuesAuthorized: false,
      grants: live.grants,
    };
  }

  private async accessFor(
    scope: DiagnosticsViewerScope,
    permission: Permission,
    supplied?: DiagnosticsAccess,
  ): Promise<DiagnosticsAccess> {
    const live = await this.authorize(scope, permission);
    return {
      ...live,
      // The controller may mark values authorised only after verifying a recent step-up proof.
      valuesAuthorized: Boolean(supplied?.valuesAuthorized && live.hasValuesPermission),
    };
  }

  /**
   * Writes only access metadata to the business audit trail in its own authorised transaction.
   * Never includes event payloads or raw filters. Fails closed when audit is unavailable.
   */
  async recordAudit(scope: DiagnosticsViewerScope, entry: DiagnosticsAuditEntry): Promise<void> {
    const db = this.db;
    if (!db) throw new ServiceUnavailableException('Diagnostics access audit unavailable');
    if (scope.actor.kind !== 'user') throw forbidden('no_permission');
    const queryRef = entry.queryRef ?? randomUUID();
    try {
      await withTx(
        db,
        { tenantId: scope.tenantId, organizationId: scope.organizationId },
        scope.actor,
        async (tx) => {
          await this.audit.record(tx, {
            action: entry.action,
            entityType: 'diagnostics_access',
            entityId: queryRef,
            meta: {
              reason: entry.reason,
              action: entry.metaAction ?? entry.action,
              receipt: scope.actor.correlationId,
              count: entry.count ?? 0,
              queryRef,
            },
          });
        },
      );
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      throw new ServiceUnavailableException('Diagnostics access audit unavailable');
    }
  }

  private async runSelect(
    access: DiagnosticsAccess,
    allowValues: boolean,
    conditions: readonly string[],
    params: unknown[],
    fetchLimit: number,
  ): Promise<ActivityRecord[]> {
    const { pool } = this.getPool();
    const client = await pool.connect();
    const limitParam = params.length + 1;
    const queryParams = [...params, fetchLimit];
    const valuesSelect = allowValues
      ? "COALESCE(sv.values_json, '{}'::jsonb)"
      : "'{}'::jsonb";
    const valuesJoin = allowValues
      ? `LEFT JOIN diag.synthetic_values sv
           ON sv.event_id = e.id
          AND sv.received_hour = date_trunc('hour', e.received_at, 'UTC')
          AND sv.tenant_id = e.tenant_id
          AND sv.organization_id = e.organization_id
          AND sv.expires_at > now()`
      : '';
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SELECT set_config('diag.tenant_id', $1, true)", [access.tenantId]);
      await client.query("SELECT set_config('diag.organization_id', $1, true)", [
        access.organizationId,
      ]);
      await client.query("SELECT set_config('diag.allow_portal', $1, true)", [
        access.allowPortal ? 'true' : 'false',
      ]);
      await client.query("SELECT set_config('diag.allow_values', $1, true)", [
        allowValues ? 'true' : 'false',
      ]);
      if (access.partyId !== null) {
        await client.query("SELECT set_config('diag.party_id', $1, true)", [access.partyId]);
      }
      const res = await client.query<ActivityRow>(
        `SELECT e.id, e.received_day::text, e.received_at, e.occurred_at,
                e.surface, e.service, e.build, e.route, e.kind, e.stage, e.result,
                e.source, e.seq::text, e.doc_id::text, e.tab_id::text, e.session_alias::text,
                e.action_id::text, e.request_id, e.trace_id, e.duration_ms, e.trusted,
                ${valuesSelect} AS detail
         FROM diag.event e
         ${valuesJoin}
         WHERE ${conditions.join(' AND ')}
         ORDER BY e.received_at DESC, e.id DESC
         LIMIT $${limitParam}`,
        queryParams,
      );
      await client.query('COMMIT');
      return res.rows.map((r) => this.toRecord(r, allowValues));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private toRecord(r: ActivityRow, allowValues: boolean): ActivityRecord {
    const raw = r.detail;
    const detail =
      allowValues && raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (scrubSecretShape(raw).value as Record<string, unknown>)
        : {};
    return {
      id: r.id,
      receivedDay: r.received_day,
      receivedAt: r.received_at.toISOString(),
      occurredAt: r.occurred_at.toISOString(),
      surface: r.surface,
      service: r.service,
      build: r.build,
      route: r.route,
      kind: r.kind,
      stage: r.stage,
      result: r.result,
      source: r.source,
      seq: r.seq === null ? null : Number(r.seq),
      docId: r.doc_id,
      tabId: r.tab_id,
      sessionAlias: r.session_alias,
      actionId: r.action_id,
      requestId: r.request_id,
      traceId: r.trace_id,
      durationMs: r.duration_ms,
      detail,
      trusted: r.trusted,
    };
  }

  /** Base predicates every read carries explicitly in addition to forced RLS. */
  private baseConditions(
    access: DiagnosticsAccess,
    query: Pick<ActivitySearchQuery, 'fromMs' | 'toMs'>,
  ): { conds: string[]; params: unknown[] } {
    const params: unknown[] = [
      access.tenantId,
      access.organizationId,
      this.policy.environment,
      query.fromMs,
      query.toMs,
    ];
    const conds = [
      'e.tenant_id = $1::uuid',
      'e.organization_id = $2::uuid',
      'e.env = $3',
      'e.received_at >= to_timestamp($4::double precision / 1000.0)',
      'e.received_at <= to_timestamp($5::double precision / 1000.0)',
      'e.received_at <= now()',
      'e.expires_at > now()',
    ];
    if (!access.allowPortal) conds.push("e.surface <> 'portal'");
    if (access.partyId !== null) {
      params.push(access.partyId);
      conds.push(`e.party_id = $${params.length}::uuid`);
    }
    return { conds, params };
  }

  private addCondition(conds: string[], params: unknown[], clause: string, value: unknown): void {
    params.push(value);
    conds.push(clause.replace('?', `$${params.length}`));
  }

  private async fetchSearchRows(
    access: DiagnosticsAccess,
    query: ActivitySearchQuery,
    fetchLimit: number,
    cursor: CursorPosition | null,
  ): Promise<ActivityRecord[]> {
    const { conds, params } = this.baseConditions(access, query);
    const add = (clause: string, value: unknown) => this.addCondition(conds, params, clause, value);
    if (query.surface) add('e.surface = ?', query.surface);
    if (query.release) add('e.build = ?', query.release);
    if (query.kind) add('e.kind = ?', query.kind);
    if (query.result) add('e.result = ?', query.result);
    if (query.route) add('e.route = ?', query.route);
    if (query.actorId) add('e.actor_id = ?::uuid', query.actorId);
    if (query.sessionAlias) add('e.session_alias = ?::uuid', query.sessionAlias);
    if (query.tabId) add('e.tab_id = ?::uuid', query.tabId);
    if (query.requestId) add('e.request_id = ?', query.requestId);
    if (query.traceId) add('e.trace_id = ?', query.traceId);
    if (query.actionId) add('e.action_id = ?::uuid', query.actionId);
    if (query.partyId) add('e.party_id = ?::uuid', query.partyId);
    if (cursor !== null) {
      params.push(cursor.receivedAt);
      const tsIndex = params.length;
      params.push(cursor.id);
      const idIndex = params.length;
      conds.push(
        `(e.received_at, e.id) < ($${tsIndex}::timestamptz, $${idIndex}::uuid)`,
      );
    }
    const allowValues = access.valuesAuthorized && access.hasValuesPermission;
    return this.runSelect(access, allowValues, conds, params, fetchLimit);
  }

  private assertWindow(query: Pick<ActivitySearchQuery, 'fromMs' | 'toMs'>): void {
    if (query.toMs < query.fromMs) {
      throw new BadRequestException('Query window is invalid');
    }
    if (query.toMs - query.fromMs > ACTIVITY_QUERY_MAX_WINDOW_MS) {
      throw new ForbiddenException('Query window exceeds 24 hours');
    }
  }

  async search(
    scope: DiagnosticsViewerScope,
    query: ActivitySearchQuery,
    supplied?: DiagnosticsAccess,
  ): Promise<ActivitySearchResponse> {
    const access = await this.accessFor(scope, 'diagnostics.read', supplied);
    this.assertWindow(query);
    const nowMs = Date.now();
    const cursor = query.cursor ? decodeCursor(query.cursor, scope.userId, query, nowMs) : null;
    const rows = await this.fetchSearchRows(access, query, query.limit + 1, cursor);
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor(scope.userId, query, last.receivedAt, last.id, nowMs) : null;
    await this.recordAudit(scope, {
      action: 'diagnostics.search',
      reason: 'operator_search',
      metaAction: 'search',
      count: items.length,
    });
    return { items, nextCursor, truncated: hasMore };
  }

  async detail(
    scope: DiagnosticsViewerScope,
    input: DiagnosticsDetailQuery,
    supplied?: DiagnosticsAccess,
  ): Promise<ActivityRecord | null> {
    const access = await this.accessFor(scope, 'diagnostics.read', supplied);
    const params: unknown[] = [
      access.tenantId,
      access.organizationId,
      this.policy.environment,
      input.receivedDay,
      input.eventId,
    ];
    const conds = [
      'e.tenant_id = $1::uuid',
      'e.organization_id = $2::uuid',
      'e.env = $3',
      'e.received_day = $4::date',
      'e.id = $5::uuid',
      'e.received_at <= now()',
      'e.expires_at > now()',
    ];
    if (!access.allowPortal) conds.push("e.surface <> 'portal'");
    if (access.partyId !== null) {
      params.push(access.partyId);
      conds.push(`e.party_id = $${params.length}::uuid`);
    }
    const allowValues = access.valuesAuthorized && access.hasValuesPermission;
    const rows = await this.runSelect(access, allowValues, conds, params, 1);
    const item = rows[0] ?? null;
    if (item === null) throw new NotFoundException('Event not found');
    await this.recordAudit(scope, {
      action: 'diagnostics.detail',
      reason: 'operator_detail',
      metaAction: 'detail',
      count: 1,
    });
    return item;
  }

  async exportJsonl(
    scope: DiagnosticsViewerScope,
    query: ActivitySearchQuery,
    supplied?: DiagnosticsAccess,
  ): Promise<{ content: string; rows: number; truncated: boolean }> {
    const access = await this.accessFor(scope, 'diagnostics.export', supplied);
    this.assertWindow(query);
    const { cursor: _cursor, ...filters } = query;
    const exportQuery: ActivitySearchQuery = {
      ...filters,
      limit: Math.min(query.limit, ACTIVITY_EXPORT_MAX_ROWS),
    };
    let content = '';
    let lines = 0;
    try {
      const rows = await this.fetchSearchRows(
        access,
        exportQuery,
        ACTIVITY_EXPORT_MAX_ROWS + 1,
        null,
      );
      if (rows.length > ACTIVITY_EXPORT_MAX_ROWS) {
        throw new PayloadTooLargeException(DIAGNOSTICS_EXPORT_TOO_LARGE);
      }
      const out: string[] = [];
      let bytes = 0;
      for (const item of rows) {
        const line = `${JSON.stringify(item)}\n`;
        const size = Buffer.byteLength(line, 'utf8');
        if (bytes + size > ACTIVITY_EXPORT_MAX_BYTES) {
          throw new PayloadTooLargeException(DIAGNOSTICS_EXPORT_TOO_LARGE);
        }
        out.push(line);
        bytes += size;
        lines += 1;
      }
      content = out.join('');
    } catch (err) {
      if (err instanceof PayloadTooLargeException) {
        await this.recordAudit(scope, {
          action: 'diagnostics.export',
          reason: 'operator_export_rejected',
          metaAction: 'export_rejected',
          count: 0,
        });
        throw err;
      }
      if (err instanceof ForbiddenException || err instanceof BadRequestException) throw err;
      await this.recordAudit(scope, {
        action: 'diagnostics.export',
        reason: 'operator_export_failed',
        metaAction: 'export_failed',
        count: 0,
      });
      throw new ServiceUnavailableException('Diagnostics store unavailable');
    }
    // Re-check live grants and scope at export completion before releasing the file.
    const completion = await this.authorize(scope, 'diagnostics.export');
    if (
      completion.allowPortal !== access.allowPortal ||
      completion.hasValuesPermission !== access.hasValuesPermission
    ) {
      throw forbidden('no_permission');
    }
    await this.recordAudit(scope, {
      action: 'diagnostics.export',
      reason: 'operator_export',
      metaAction: 'export',
      count: lines,
    });
    return { content, rows: lines, truncated: false };
  }
}
