import {
  type ActivityRecord,
  type ActivitySearchQuery,
  type ActivitySearchResponse,
} from '@bos/contracts';
import {
  ACTIVITY_EXPORT_MAX_BYTES,
  ACTIVITY_EXPORT_MAX_ROWS,
  ACTIVITY_QUERY_MAX_WINDOW_MS,
} from '@bos/contracts/constants';
import { createDiagPool, type DiagPoolHandle } from '@bos/db';
import { ForbiddenException, Injectable, OnModuleDestroy } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';
import { ActivityPolicyService } from './activity-policy.service';

export interface DiagnosticsViewerScope {
  tenantId: string;
  organizationId: string;
  userId: string;
  subject: string;
  allowPortal: boolean;
  allowValues: boolean;
}

@Injectable()
export class ActivityQueryService implements OnModuleDestroy {
  private handle: DiagPoolHandle | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly policy: ActivityPolicyService,
  ) {}

  private getPool(): DiagPoolHandle {
    if (!this.handle) {
      const url = this.config.DIAG_DATABASE_URL;
      if (!url) throw new Error('DIAG_DATABASE_URL is not configured');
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

  assertOperator(subject: string): void {
    if (!this.policy.isAuthorizedOperator(subject)) {
      throw new ForbiddenException('Operator is not enrolled in DIAG_OPERATOR_SUBS');
    }
  }

  async search(
    scope: DiagnosticsViewerScope,
    query: ActivitySearchQuery,
  ): Promise<ActivitySearchResponse> {
    this.assertOperator(scope.subject);
    if (query.toMs - query.fromMs > ACTIVITY_QUERY_MAX_WINDOW_MS) {
      throw new ForbiddenException('Query window exceeds 24 hours');
    }
    const { pool } = this.getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SELECT set_config('diag.tenant_id', $1, true)", [scope.tenantId]);
      await client.query("SELECT set_config('diag.organization_id', $1, true)", [
        scope.organizationId,
      ]);
      await client.query("SELECT set_config('diag.allow_portal', $1, true)", [
        scope.allowPortal ? 'true' : 'false',
      ]);
      await client.query("SELECT set_config('diag.allow_values', $1, true)", [
        scope.allowValues ? 'true' : 'false',
      ]);

      const conds: string[] = [
        'received_at >= to_timestamp($1::double precision / 1000.0)',
        'received_at <= to_timestamp($2::double precision / 1000.0)',
      ];
      const params: unknown[] = [query.fromMs, query.toMs];
      const add = (clause: string, val: unknown) => {
        params.push(val);
        conds.push(clause.replace('?', `$${params.length}`));
      };

      if (query.surface) add('surface = ?', query.surface);
      if (query.release) add('build = ?', query.release);
      if (query.kind) add('kind = ?', query.kind);
      if (query.result) add('result = ?', query.result);
      if (query.route) add('route = ?', query.route);
      if (query.actorId) add('actor_id = ?::uuid', query.actorId);
      if (query.sessionAlias) add('session_alias = ?::uuid', query.sessionAlias);
      if (query.tabId) add('tab_id = ?::uuid', query.tabId);
      if (query.requestId) add('request_id = ?', query.requestId);
      if (query.traceId) add('trace_id = ?', query.traceId);
      if (query.actionId) add('action_id = ?::uuid', query.actionId);
      if (query.partyId) add('party_id = ?::uuid', query.partyId);

      params.push(query.limit + 1);
      const res = await client.query<{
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
        detail: Record<string, unknown>;
        trusted: boolean;
      }>(
        `SELECT id, received_day::text, received_at, occurred_at,
                surface, service, build, route, kind, stage, result,
                source, seq::text, doc_id::text, tab_id::text, session_alias::text,
                action_id::text, request_id, trace_id, duration_ms, detail, trusted
         FROM diag.event
         WHERE ${conds.join(' AND ')}
         ORDER BY received_at DESC, id DESC
         LIMIT $${params.length}`,
        params,
      );
      await client.query('COMMIT');

      const hasMore = res.rows.length > query.limit;
      const rows = hasMore ? res.rows.slice(0, query.limit) : res.rows;
      const items: ActivityRecord[] = rows.map((r) => ({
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
        detail: r.detail,
        trusted: r.trusted,
      }));
      const last = items[items.length - 1];
      return {
        items,
        nextCursor: hasMore && last ? `${last.receivedAt}|${last.id}` : null,
        truncated: hasMore,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async exportJsonl(
    scope: DiagnosticsViewerScope,
    query: ActivitySearchQuery,
  ): Promise<{ content: string; rows: number; truncated: boolean }> {
    const page = await this.search(scope, { ...query, limit: Math.min(query.limit, ACTIVITY_EXPORT_MAX_ROWS) });
    const lines: string[] = [];
    let bytes = 0;
    let truncated = page.truncated;
    for (const item of page.items) {
      const line = `${JSON.stringify(item)}\n`;
      const size = Buffer.byteLength(line, 'utf8');
      if (bytes + size > ACTIVITY_EXPORT_MAX_BYTES) {
        truncated = true;
        break;
      }
      lines.push(line);
      bytes += size;
    }
    return { content: lines.join(''), rows: lines.length, truncated };
  }
}
