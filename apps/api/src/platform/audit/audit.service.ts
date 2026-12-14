// The audit trail's application side. Serves the NFR "every change is audited, and the trail is
// tamper-evident" (ADR 0020).
//
// bos_app has no table right on audit.audit_events, so everything here goes through SQL functions:
//   * audit.record()        appends a domain event inside the caller's withTx transaction;
//   * audit.entity_user_actors()  reads distinct actors for approval exclusions in the caller's transaction;
//   * audit.read_events()   lists events (SECURITY DEFINER, filtered by the tenant we pass in);
//   * audit.verify_chain()  recomputes one month's hash chain.
// The two readers take their scope as arguments and need no bos.* settings, so reads run on the plain pool
// and work in the worker too (no request, no ctx()).
import {
  AUDIT_EXPORT_MAX_ROWS,
  type AuditEventDto,
  type AuditExportRequest,
  type ChainVerifyDto,
  ChainVerifyDtoSchema,
} from '@bos/contracts';
import { auditExports } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { pgErrorCode } from '../db/busy';
import { DB, type Db, type DbTransaction, inTransaction } from '../db/db.module';
import type { Principal } from '../authz/principal';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import {
  AUDIT_EXPORT_MAX_PAGES,
  AUDIT_EXPORT_PAGE,
  auditCsvLine,
  auditCsvStart,
} from './audit-export';
import { visibleAuditEvents } from './audit-visibility';
import { loadApprovalDocumentTypes } from './people-audit-approvals';
import { loadDocumentAuditVisibility } from './people-audit-documents';
import { loadPeopleAuditReach } from './people-audit-reach';
import type { ApprovalDocumentTypes } from './people-redaction';

export interface AuditRecordInput {
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
}

export interface AuditListQuery {
  entityType?: string | undefined;
  entityId?: string | undefined;
  /** Exact actor id (a user uuid, `system:<job>`, ...). */
  actorId?: string | undefined;
  /** Exact action name. */
  action?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  /** The last event id the caller has seen (a bigint as a string); the page starts after it. */
  afterId?: string | undefined;
  /** Newest first, the events older than this id (a bigint as a string). */
  beforeId?: string | undefined;
  limit: number;
  /** `asc` (the default) pages forward from `afterId`; `desc` returns the newest `limit` events, newest first. */
  order?: 'asc' | 'desc' | undefined;
  /** Read the whole tenant, not only the caller's entity (the audit rows of other entities are then included). */
  tenantWide?: boolean | undefined;
}

/** audit.read_events returns at most this many rows per call. */
const READ_EVENTS_MAX = 500;

/**
 * How many id-only pages a newest-first read may walk before it refuses (200 x 500: 100,000 or more
 * matching events). A larger result needs a narrower filter (`from`, `entityId`) instead of an ever longer scan.
 */
export const NEWEST_FIRST_MAX_PAGES = 200;

/** Too many matching events to find the newest ones within NEWEST_FIRST_MAX_PAGES. */
export class AuditNewestFirstTooLargeError extends Error {
  constructor() {
    super(
      `${NEWEST_FIRST_MAX_PAGES * READ_EVENTS_MAX} or more audit events match; narrow the list with from or entityId.`,
    );
    this.name = 'AuditNewestFirstTooLargeError';
  }
}

/**
 * One row of audit.read_events as node-postgres returns it. Columns are picked explicitly in the query so
 * that dates and addresses arrive as the text we want (see `list`); bigints are strings, bytea is a Buffer.
 * A `type` alias, not an interface: drizzle's execute() wants a Record<string, unknown>, and only aliases
 * get the implicit index signature.
 */
type AuditRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  chain_month: string;
  seq: string;
  occurred_at: string;
  actor_kind: AuditEventDto['actorKind'];
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before: unknown;
  after: unknown;
  meta: unknown;
  before_text: string | null;
  after_text: string | null;
  meta_text: string | null;
  ip: string | null;
  user_agent: string | null;
  correlation_id: string;
  prev_hash: Buffer;
  hash: Buffer;
};

type VerifyRow = {
  ok: boolean;
  rows: string;
  first_bad_seq: string | null;
  /** Absent from rows until verify_chain has a `reason` column (migration 0008). */
  reason?: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The actor of the service's read-only transactions. Nothing is written in them, so it is never stored. */
export const AUDIT_READ_JOB = 'audit-read';

/** The plain pool (the as-built service callers of `list`) or a transaction. */
type AuditReader = Db | DbTransaction;

/** One page of `listWithApprovalTypes`: the rows before any filter, and the document types of their requests. */
export interface AuditListRead {
  items: AuditEventDto[];
  approvalTypes: ApprovalDocumentTypes;
}

/** The largest bigint: "before this id" with it means "the newest events". */
export const AUDIT_ID_MAX = '9223372036854775807';
/** The chain check's own statement limit, under the API pool's 35 s client-side query_timeout (tx.ts:41). */
export const AUDIT_VERIFY_TIMEOUT_MS = 30_000;

/** The opaque cursor of a newest-first page (R-39): base64url of `a1:<id>`, `id` the oldest raw row scanned. */
export function encodeAuditCursor(id: string): string {
  return Buffer.from(`a1:${id}`, 'utf8').toString('base64url');
}

/** The id inside a cursor this API made (any bigint id), or null for any other text. */
export function decodeAuditCursor(cursor: string): string | null {
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  const id = /^a1:([1-9]\d{0,18}|0)$/.exec(text)?.[1];
  if (id === undefined || BigInt(id) > BigInt(AUDIT_ID_MAX)) return null;
  return id;
}

/** One newest-first page before the deny filter: the raw rows kept, the cursor, and their requests' document types. */
export interface AuditPage {
  items: AuditEventDto[];
  nextCursor: string | null;
  /** Read in the same transaction as `items` (R-13, R3B-A05). */
  approvalTypes: ApprovalDocumentTypes;
}

/** One event and the document types of the requests it names, read in one transaction (R-13, R3B-A05). */
export interface AuditEventRead {
  event: AuditEventDto;
  approvalTypes: ApprovalDocumentTypes;
}

/** The chain check of one month was cancelled by AUDIT_VERIFY_TIMEOUT_MS; retrying gives the same result. */
export class AuditVerifyTooSlowError extends Error {
  constructor(month: string) {
    super(
      `Checking ${month} took longer than 30 seconds, so it was stopped. Trying again will not help. The monthly seal job checks each closed month on the worker; ask support for its result.`,
    );
    this.name = 'AuditVerifyTooSlowError';
  }
}

/** One call of audit.search_events. null means "no filter". */
interface AuditSearch {
  organizationId: string | null;
  entityType: string | null;
  entityId: string | null;
  actorId: string | null;
  action: string | null;
  from: Date | null;
  to: Date | null;
  beforeId: string | null;
  afterId: string | null;
  limit: number;
}

/** `undefined` and `null` both mean "no value" (SQL NULL); anything else is sent as JSON text. */
function jsonOrNull(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Appends a domain event (one that is not a row change, e.g. `approval.approved`) to the caller's
   * transaction. Tenant, organization and actor come from the bos.* settings that withTx stamped, so a
   * transaction opened any other way makes audit.record() raise instead of writing an unattributed row.
   */
  async record(tx: DbTransaction, e: AuditRecordInput): Promise<void> {
    await tx.execute(
      sql`SELECT audit.record(${e.action}, ${e.entityType}, ${e.entityId},
        ${jsonOrNull(e.before)}::jsonb, ${jsonOrNull(e.after)}::jsonb, ${jsonOrNull(e.meta)}::jsonb)`,
    );
  }

  async entityUserActors(
    tx: DbTransaction,
    entityType: string,
    entityId: string,
    actions: readonly string[],
  ): Promise<string[]> {
    const result = await tx.execute<{ actor_id: string }>(
      sql`SELECT actor_id FROM audit.entity_user_actors(${entityType}, ${entityId}, ${sql.param(actions)}::text[])`,
    );
    return result.rows.map((row) => row.actor_id);
  }

  /**
   * Events of the caller's tenant and organization in id order, optionally filtered. `order: 'desc'`
   * returns the newest `limit` events instead, newest first (see `listNewestFirst`).
   */
  async list(scope: TxScope, q: AuditListQuery): Promise<AuditEventDto[]> {
    return this.read(scope, (tx) => this.listIn(tx, scope, q));
  }

  /**
   * One page as `list` returns it, plus the document type of every approval request its approval-linked rows name,
   * both read in one READ_ONLY transaction (P7, H01; R-13, R3B-A05). The lookup runs no query for a page without
   * approval-linked rows. GET v1/audit filters with both.
   */
  listWithApprovalTypes(scope: TxScope, q: AuditListQuery): Promise<AuditListRead> {
    return this.read(scope, async (tx) => {
      const items = await this.listIn(tx, scope, q);
      return { items, approvalTypes: await loadApprovalDocumentTypes(tx, scope, items) };
    });
  }

  /**
   * The read behind `list`: a filter on the person, the action or `beforeId` goes through audit.search_events;
   * otherwise the as-built paths (forward pages, or the newest-first walk) are kept.
   */
  private listIn(reader: AuditReader, scope: TxScope, q: AuditListQuery): Promise<AuditEventDto[]> {
    if (q.actorId !== undefined || q.action !== undefined || q.beforeId !== undefined) {
      return this.searchList(reader, scope, q);
    }
    if (q.order === 'desc') return this.listNewestFirst(reader, scope, q);
    return this.readPage(reader, scope, q);
  }

  private async searchList(
    reader: AuditReader,
    scope: TxScope,
    q: AuditListQuery,
  ): Promise<AuditEventDto[]> {
    const desc = q.order === 'desc';
    return this.readSearch(reader, scope, {
      organizationId: q.tenantWide ? null : scope.organizationId,
      entityType: q.entityType ?? null,
      entityId: q.entityId ?? null,
      actorId: q.actorId ?? null,
      action: q.action ?? null,
      from: q.from ?? null,
      to: q.to ?? null,
      beforeId: desc ? (q.beforeId ?? AUDIT_ID_MAX) : null,
      afterId: desc ? null : (q.afterId ?? null),
      limit: q.limit,
    });
  }

  /** One newest-first page from a bounded raw scan (R-39); `q.order` and `q.afterId` are ignored. */
  async page(scope: TxScope, q: AuditListQuery): Promise<AuditPage> {
    // One raw row more than the page: when it exists, an older row exists, so the cursor is exact below 500.
    const scan = Math.min(q.limit + 1, READ_EVENTS_MAX);
    const { rows, approvalTypes } = await this.read(scope, async (tx) => {
      const found = await this.readSearch(tx, scope, {
        organizationId: q.tenantWide ? null : scope.organizationId,
        entityType: q.entityType ?? null,
        entityId: q.entityId ?? null,
        actorId: q.actorId ?? null,
        action: q.action ?? null,
        from: q.from ?? null,
        to: q.to ?? null,
        beforeId: q.beforeId ?? AUDIT_ID_MAX,
        afterId: null,
        limit: scan,
      });
      return {
        rows: found,
        approvalTypes: await loadApprovalDocumentTypes(tx, scope, found.slice(0, q.limit)),
      };
    });
    const items = rows.slice(0, q.limit);
    const last = items.at(-1);
    // From the raw scan, before any deny filter: a page whose rows are all withheld still leads on (R-39).
    const nextCursor =
      rows.length === scan && last !== undefined ? encodeAuditCursor(last.id) : null;
    return { items, nextCursor, approvalTypes };
  }

  /** One event of the caller's tenant and entity, with its approval types, or null. */
  getEvent(scope: TxScope, id: string): Promise<AuditEventRead | null> {
    const afterId = (BigInt(id) - 1n).toString();
    return this.read(scope, async (tx) => {
      const [event] = await this.readSearch(tx, scope, {
        organizationId: scope.organizationId,
        entityType: null,
        entityId: null,
        actorId: null,
        action: null,
        from: null,
        to: null,
        beforeId: null,
        afterId,
        limit: 1,
      });
      if (event === undefined || event.id !== id) return null;
      return { event, approvalTypes: await loadApprovalDocumentTypes(tx, scope, [event]) };
    });
  }

  /** The distinct action names of the caller's tenant and entity, sorted. */
  async listActions(scope: TxScope): Promise<string[]> {
    const result = await this.read(scope, (tx) =>
      tx.execute<{ action: string }>(
        // A SETOF text function names its one column after itself; the alias names it action.
        sql`SELECT a.action FROM audit.list_actions(${scope.tenantId}::uuid, ${scope.organizationId}::uuid) AS a(action)`,
      ),
    );
    return result.rows.map((r) => r.action);
  }

  /** Writes the CSV of an export through `write`, then its audit_exports row and its audit.export event, on `tx`. */
  async exportCsv(
    tx: DbTransaction,
    scope: TxScope,
    request: AuditExportRequest,
    principal: Principal,
    write: (chunk: string) => void,
  ): Promise<{ exportId: string; rowCount: number; truncated: boolean }> {
    write(auditCsvStart());
    let cursor = AUDIT_ID_MAX;
    let rowCount = 0;
    let truncated = false;
    // Every read is on `tx`, so each search runs under the transaction's statement limit and it is never idle.
    pages: for (let page = 0; ; page += 1) {
      if (page === AUDIT_EXPORT_MAX_PAGES) {
        truncated = true;
        break;
      }
      const rows = await this.readSearch(tx, scope, {
        organizationId: scope.organizationId,
        entityType: request.entityType ?? null,
        entityId: request.entityId ?? null,
        actorId: request.actorId ?? null,
        action: request.action ?? null,
        from: request.from === undefined ? null : new Date(request.from),
        to: request.to === undefined ? null : new Date(request.to),
        beforeId: cursor,
        afterId: null,
        limit: AUDIT_EXPORT_PAGE,
      });
      if (rows.length === 0) break;
      const approvalTypes = await loadApprovalDocumentTypes(tx, scope, rows);
      const reach = await loadPeopleAuditReach(tx, scope, principal);
      const documentVisibility = await loadDocumentAuditVisibility(tx, scope, principal, rows);
      let lines = '';
      for (const e of visibleAuditEvents(
        principal,
        rows,
        approvalTypes,
        reach,
        documentVisibility,
      )) {
        if (rowCount === AUDIT_EXPORT_MAX_ROWS) {
          truncated = true;
          if (lines !== '') write(lines);
          break pages;
        }
        lines += auditCsvLine(e);
        rowCount += 1;
      }
      if (lines !== '') write(lines);
      const oldest = rows.at(-1);
      if (rows.length < AUDIT_EXPORT_PAGE || oldest === undefined) break;
      // The oldest raw row of the page, visible or not: withheld rows still move the scan on.
      cursor = oldest.id;
    }
    const [row] = await tx
      .insert(auditExports)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        requestedBy: principal.userId,
        filters: { ...request },
        rowCount,
      })
      .returning({ id: auditExports.id });
    if (row === undefined) throw new Error('audit_exports insert returned no row');
    await this.record(tx, {
      action: 'audit.export',
      entityType: 'audit_export',
      entityId: row.id,
      after: { filters: request, rowCount, truncated },
    });
    return { exportId: row.id, rowCount, truncated };
  }

  /** Every read of this service that is not given a transaction and must see one (R-07): READ_ONLY, no tenant lock. */
  private read<T>(scope: TxScope, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return withTx(this.db, scope, systemActor(AUDIT_READ_JOB), fn, READ_ONLY);
  }

  /**
   * The newest `limit` events, newest first. audit.read_events only pages forward by id and bos_app has no
   * right on audit.audit_events, so the end cannot be read directly: this walks the matching ids forward
   * (ids only, 500 per call), keeps the last `limit + 1`, then reads the full rows of the tail in one more
   * call and reverses them. Ids are compared by position only, never as numbers.
   *
   * Cost grows with the number of matching events (one round trip per 500), so the walk stops at
   * NEWEST_FIRST_MAX_PAGES and refuses rather than return the tail of a truncated scan. Events appended
   * after the walk has passed are not included.
   */
  private async listNewestFirst(
    reader: AuditReader,
    scope: TxScope,
    q: AuditListQuery,
  ): Promise<AuditEventDto[]> {
    const keep = q.limit + 1;
    let tail: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page += 1) {
      if (page === NEWEST_FIRST_MAX_PAGES) throw new AuditNewestFirstTooLargeError();
      // Annotated: `cursor` feeds this query and is set from its rows, which TypeScript cannot infer.
      const result: { rows: { id: string }[] } = await (reader as Db).execute<{ id: string }>(sql`
        SELECT id
          FROM audit.read_events(
            ${scope.tenantId}::uuid, ${q.tenantWide ? null : scope.organizationId}::uuid,
            ${q.entityType ?? null}::text, ${q.entityId ?? null}::text,
            ${q.from?.toISOString() ?? null}::timestamptz, ${q.to?.toISOString() ?? null}::timestamptz,
            ${cursor}::bigint, ${READ_EVENTS_MAX}::integer)`);
      const ids = result.rows.map((row) => String(row.id));
      tail = [...tail, ...ids].slice(-keep);
      const last = ids.at(-1);
      if (ids.length < READ_EVENTS_MAX || last === undefined) break;
      cursor = last;
    }
    // With limit + 1 ids in hand, the first one is the cursor and the rest are exactly the newest `limit`.
    const afterId = tail.length === keep ? tail[0] : undefined;
    const events = await this.readPage(reader, scope, { ...q, afterId, limit: q.limit });
    return events.reverse();
  }

  /** One forward page of audit.read_events, with the actors' display names. */
  private async readPage(
    reader: AuditReader,
    scope: TxScope,
    q: AuditListQuery,
  ): Promise<AuditEventDto[]> {
    // Why to_char/host instead of the driver's own conversion: node-postgres turns timestamptz into a JS
    // Date (milliseconds) and date into a Date at local midnight, but the stored hash covers microseconds
    // and a date without a time zone. Formatting in SQL keeps the exposed values equal to what was hashed,
    // so an outside verifier can recompute them.
    //
    // The jsonb columns come twice: parsed (before/after/meta, for display) and as Postgres's own ::text
    // (*_text, returned as `canonical`). The hash covers the ::text form, which sorts keys and keeps numbers
    // like 1.50; parsing in node and re-serialising loses both, so only the text can be hashed again.
    const result = await (reader as Db).execute<AuditRow>(sql`
      SELECT id, tenant_id, organization_id,
             to_char(chain_month, 'YYYY-MM-DD') AS chain_month,
             seq,
             to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
             actor_kind, actor_id, action, entity_type, entity_id, before, after, meta,
             before::text AS before_text, after::text AS after_text, meta::text AS meta_text,
             host(ip) AS ip, user_agent, correlation_id, prev_hash, hash
        FROM audit.read_events(
          ${scope.tenantId}::uuid, ${q.tenantWide ? null : scope.organizationId}::uuid,
          ${q.entityType ?? null}::text, ${q.entityId ?? null}::text,
          ${q.from?.toISOString() ?? null}::timestamptz, ${q.to?.toISOString() ?? null}::timestamptz,
          ${q.afterId ?? null}::bigint, ${q.limit}::integer)`);
    const events = result.rows.map(toDto);
    const names = await this.displayNames(
      scope,
      events.flatMap((e) => (e.actorKind === 'user' ? [e.actorId] : [])),
      reader,
    );
    return events.map((e) => ({
      ...e,
      actorDisplayName:
        e.actorKind === 'user' ? (names.get(e.actorId.toLowerCase()) ?? null) : null,
    }));
  }

  /**
   * One call of audit.search_events, sorted (the function's two branches give no order): newest first when paging
   * back from `beforeId`, oldest first otherwise. Ids are bigints: compared as BigInt, never as text.
   */
  private async readSearch(
    reader: AuditReader,
    scope: TxScope,
    s: AuditSearch,
  ): Promise<AuditEventDto[]> {
    const result = await (reader as Db).execute<AuditRow>(sql`
      SELECT id, tenant_id, organization_id,
             to_char(chain_month, 'YYYY-MM-DD') AS chain_month,
             seq,
             to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
             actor_kind, actor_id, action, entity_type, entity_id, before, after, meta,
             before::text AS before_text, after::text AS after_text, meta::text AS meta_text,
             host(ip) AS ip, user_agent, correlation_id, prev_hash, hash
        FROM audit.search_events(
          ${scope.tenantId}::uuid, ${s.organizationId}::uuid,
          ${s.entityType}::text, ${s.entityId}::text, ${s.actorId}::text, ${s.action}::text,
          ${s.from?.toISOString() ?? null}::timestamptz, ${s.to?.toISOString() ?? null}::timestamptz,
          ${s.beforeId}::bigint, ${s.afterId}::bigint, ${s.limit}::integer)`);
    const newestFirst = s.beforeId !== null;
    const events = result.rows.map(toDto).sort((a, b) => {
      const order = BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0;
      return newestFirst ? -order : order;
    });
    const names = await this.displayNames(
      scope,
      events.flatMap((e) => (e.actorKind === 'user' ? [e.actorId] : [])),
      reader,
    );
    return events.map((e) => ({
      ...e,
      actorDisplayName:
        e.actorKind === 'user' ? (names.get(e.actorId.toLowerCase()) ?? null) : null,
    }));
  }

  /**
   * Display names for the people behind a page of events, in one query. Only the name is read, never the
   * address, and only users of the caller's tenant (users are tenant-scoped, ADR 0027): an actor id that
   * belongs to another tenant, was never a user, or is not a uuid (`system:<job>`) simply has no entry.
   * This is read-side decoration; the stored events and the hash chain are untouched.
   */
  private async displayNames(
    scope: TxScope,
    actorIds: readonly string[],
    reader: AuditReader,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(actorIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
    const names = new Map<string, string>();
    if (ids.length === 0) return names;
    const result = await (reader as Db).execute<{ id: string; display_name: string | null }>(sql`
      SELECT id, display_name FROM app.users
       WHERE tenant_id = ${scope.tenantId}::uuid
         AND id IN (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`);
    for (const row of result.rows) {
      const name = row.display_name?.trim();
      if (name) names.set(row.id.toLowerCase(), name);
    }
    return names;
  }

  /**
   * Recomputes the hash chain of one UTC month for one tenant. `month` is 'YYYY-MM'; the caller has
   * validated it. pg returns the two bigint columns as strings, so they become numbers here (a month's row
   * count and sequence numbers stay far below 2^53).
   */
  async verifyChain(tenantId: string, month: string): Promise<ChainVerifyDto> {
    // `reason` (why the chain failed) is read through to_jsonb(v) instead of by column name: that gives the
    // value once verify_chain returns it and NULL before, so this query does not depend on migration order.
    // Its own transaction and limit (audit#5): 30 s, under the API pool's 35 s client timeout, instead of the 15 s
    // default; the tenant setting lets audit.verify_chain check it once X-T06 requires it (R-08). No withTx: the
    // check writes nothing and needs no actor. Never above the session's own limit (0 = none): a pool set below
    // 30 s has a client timeout of its limit + 5 s, which must not fire before the server's 57014.
    const result = await inTransaction(this.db, async (tx) => {
      await tx.execute(
        sql`SELECT set_config('statement_timeout', least(${AUDIT_VERIFY_TIMEOUT_MS}::int, nullif((SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout'), 0)) || 'ms', true), set_config('bos.tenant_id', ${tenantId}, true)`,
      );
      return tx.execute<VerifyRow>(
        sql`SELECT v.ok, v."rows", v.first_bad_seq, to_jsonb(v)->>'reason' AS reason
              FROM audit.verify_chain(${tenantId}::uuid, ${`${month}-01`}::date) v`,
      );
    }).catch((error: unknown) => {
      // A cancelled check would be cancelled again: say so, rather than the db_busy "retry in 5 s".
      if (pgErrorCode(error) === '57014') throw new AuditVerifyTooSlowError(month);
      throw error;
    });
    // verify_chain always returns exactly one row, even for a month with no events (ok, 0 rows).
    const row = result.rows[0];
    if (!row) throw new Error('audit.verify_chain returned no row');
    return ChainVerifyDtoSchema.parse({
      tenantId,
      month,
      ok: row.ok,
      rows: Number(row.rows),
      firstBadSeq: row.first_bad_seq === null ? null : Number(row.first_bad_seq),
      reason: row.reason ?? null,
    });
  }
}

function toDto(r: AuditRow): AuditEventDto {
  return {
    id: String(r.id),
    tenantId: r.tenant_id,
    organizationId: r.organization_id,
    chainMonth: r.chain_month,
    seq: Number(r.seq),
    occurredAt: r.occurred_at,
    actorKind: r.actor_kind,
    actorId: r.actor_id,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    before: r.before,
    after: r.after,
    meta: r.meta,
    canonical: { before: r.before_text, after: r.after_text, meta: r.meta_text },
    ip: r.ip,
    userAgent: r.user_agent,
    correlationId: r.correlation_id,
    prevHash: r.prev_hash.toString('hex'),
    hash: r.hash.toString('hex'),
  };
}
