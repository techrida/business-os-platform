// HandoversService (P5-U3, US-204/205/206, D-P5-15): the Sales-to-delivery handover of a confirmed sales order.
// Sales (own) or PMO drafts the checklist and proposes a Project Manager, submits it with the commercial evidence,
// and the proposed PM accepts (a Draft project is created in the same transaction) or returns it with a reason.
// The second return alerts PMO and the Operations Head. PMO, Management and the Founder may hand a submitted or
// returned handover to another PM.
// Serves the NFRs:
// - "every change is audited": each write records before/after (and the reason) in the same transaction;
// - "lock order" (P7): every write locks the handover row FOR NO KEY UPDATE before its first audited write and runs
//   with the lazy audit lock; the whole transaction is retried on a deadlock (withProjectTx);
// - "the database is the backstop": one handover per order and one project per handover are unique constraints,
//   mapped to the same 409 codes the pre-checks give (pg-errors.ts);
// - "deny by default": every read is scoped to the caller's entity; a handover the caller cannot read is a 404.
// X3: Sales holds the handover grants with scope `own`; a handover is theirs only while they own its order's
// quotation now. Stricter than sales-orders' canOnOrder: the order's creator gets nothing once the quotation moves,
// and list, detail and every write apply this one rule.
// X8 (departure, named in the PR): evidence is any live, non-infected document of this entity, as in
// sales-orders/delivery-billing.ts, looser than assertEvidenceDocument's owner rules.
import {
  DecideHandoverBodySchema,
  HANDOVER_CHECKLIST_ITEMS,
  HandoverChecklistEntrySchema,
  SaveHandoverBodySchema,
  handoverNeedsEscalation,
  missingHandoverItems,
  type DecideHandoverBody,
  type HandoverChecklistEntry,
  type HandoverDto,
  type HandoverStatus,
  type Permission,
  type SaveHandoverBody,
} from '@bos/contracts';
import {
  documentVersions,
  documents,
  projectHandovers,
  quotations,
  salesOrders,
  scoped,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { can, type Decision } from '../../platform/authz/can';
import { type Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { newestNonRejected } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { withProjectTx } from './project-lock';
import { ProjectsCaller } from './projects.caller';
import { ProjectsLifecycleService } from './projects-lifecycle.service';

/** Injection token for a test clock; production falls back to the system time. */
export const HANDOVERS_CLOCK = Symbol('HANDOVERS_CLOCK');

/** The idempotency command of the accept: a replay with the same key returns the same project (H8). */
export const HANDOVER_ACCEPT_COMMAND = 'project.handover.accept';
/** The idempotency command of the return. */
export const HANDOVER_RETURN_COMMAND = 'project.handover.return';
/** The project type a handover project starts with; the handover carries none, the PM may change it later. */
export const HANDOVER_PROJECT_TYPE = 'service';

const AUDIT_ENTITY = 'project_handovers';
const EDITABLE: readonly HandoverStatus[] = ['draft', 'returned'];
const REASSIGNABLE: readonly HandoverStatus[] = ['submitted', 'returned'];

type HandoverRow = typeof projectHandovers.$inferSelect;
type OrderRow = typeof salesOrders.$inferSelect;

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Handover not found' });
const orderNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  new UnprocessableEntityException({ code, message, ...extra });
const forbidden = (reason: string) =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });
const staleVersion = () =>
  new ConflictException('This record was changed by someone else; reload it and try again');
const invalidEvidence = () =>
  unprocessable(
    'invalid_evidence_document',
    'An evidence file is not a live, clean document of this entity',
  );
const notEditable = () =>
  conflict('handover_not_editable', 'The handover can change only while it is a draft or returned');
const notSubmitted = () =>
  conflict('handover_not_submitted', 'The handover is not waiting for a decision');

/** Staff only: the handover carries internal commercial terms. */
function assertStaff(p: Principal): void {
  if (p.orgKind !== 'staff') throw forbidden('no_permission');
}

/** Route-level check: the grant alone. */
function assertGrant(p: Principal, action: Permission): void {
  const d = can(p, action);
  if (!d.allowed) throw forbidden(d.reason);
}

/** The one person `own` reaches a handover through: the current owner of its order's quotation (X3). */
interface HandoverOwners {
  tenantId: string;
  organizationId: string;
  quotationOwnerUserId: string | null;
}

/** X3: the current quotation owner alone; the list predicate (`list`) applies the same rule in SQL. */
function canOnHandover(p: Principal, action: Permission, o: HandoverOwners): Decision {
  return can(p, action, {
    tenantId: o.tenantId,
    organizationId: o.organizationId,
    ownerUserId: o.quotationOwnerUserId,
  });
}

/** A handover the caller cannot read is a 404; one they read but may not change is a 403. */
function assertOnHandover(p: Principal, action: Permission, o: HandoverOwners): void {
  if (!canOnHandover(p, 'project.handover.read', o).allowed) throw notFound();
  const d = canOnHandover(p, action, o);
  if (!d.allowed) throw forbidden(d.reason);
}

/** The controller parses too; the service re-checks so an in-process caller cannot skip the schema (H5). */
function parseOr400<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'invalid_request',
      message: parsed.error.issues
        .map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message))
        .join('; '),
    });
  }
  return parsed.data;
}

/** The stored checklist, read back through the contract (an entry the schema refuses is dropped). */
function checklistOf(row: HandoverRow): HandoverChecklistEntry[] {
  const raw = Array.isArray(row.checklist) ? (row.checklist as unknown[]) : [];
  const entries: HandoverChecklistEntry[] = [];
  for (const e of raw) {
    const parsed = HandoverChecklistEntrySchema.safeParse(e);
    if (parsed.success) entries.push(parsed.data);
  }
  const order = (item: string) => HANDOVER_CHECKLIST_ITEMS.findIndex((i) => i === item);
  return entries.sort((a, b) => order(a.item) - order(b.item));
}

function toDto(row: HandoverRow): HandoverDto {
  if (row.customerPartyId === null) throw new Error('handover customer is null');
  return {
    id: row.id,
    salesOrderId: row.salesOrderId,
    quotationId: row.quotationId,
    customerPartyId: row.customerPartyId,
    status: row.status,
    checklist: checklistOf(row),
    proposedProjectManagerUserId: row.proposedProjectManagerUserId,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    submittedByUserId: row.submittedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decidedByUserId: row.decidedBy,
    returnReason: row.returnReason,
    returnCount: row.returnCount,
    projectId: row.projectId,
    version: row.version,
  };
}

/** What an audit row keeps of the handover. */
function snapshot(row: HandoverRow): Record<string, unknown> {
  return {
    status: row.status,
    checklist: row.checklist,
    proposedProjectManagerUserId: row.proposedProjectManagerUserId,
    submittedAt: row.submittedAt,
    submittedBy: row.submittedBy,
    decidedAt: row.decidedAt,
    decidedBy: row.decidedBy,
    returnReason: row.returnReason,
    returnCount: row.returnCount,
    escalatedAt: row.escalatedAt,
    projectId: row.projectId,
    version: row.version,
  };
}

export interface HandoverListFilter {
  status?: HandoverStatus | undefined;
  salesOrderId?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface HandoverList {
  items: HandoverDto[];
  /** Every handover the caller reads under the filter, for the list's total-count header. */
  total: number;
}

@Injectable()
export class HandoversService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: ProjectsCaller,
    private readonly lifecycle: ProjectsLifecycleService,
    @Optional() @Inject(NotifyService) private readonly notify: NotifyService | undefined,
    @Optional()
    @Inject(HANDOVERS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------------------------------------- commands

  /**
   * H9: a draft handover of a confirmed sales order (409 sales_order_not_confirmed otherwise), one per order
   * (409 handover_exists, also from the unique constraint). Customer and quotation are copied from the order.
   */
  async create(body: { salesOrderId: string }): Promise<HandoverDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.write');
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const order = await this.loadOrder(tx, scope, body.salesOrderId);
      if (order === undefined) throw orderNotFound();
      const owners = await this.ownersOf(tx, scope, order);
      if (!canOnHandover(p, 'project.handover.read', owners).allowed) throw orderNotFound();
      const d = canOnHandover(p, 'project.handover.write', owners);
      if (!d.allowed) throw forbidden(d.reason);
      if (order.status !== 'confirmed') {
        throw conflict('sales_order_not_confirmed', 'A handover needs a confirmed sales order');
      }
      const existing = await tx
        .select({ id: projectHandovers.id })
        .from(projectHandovers)
        .where(scoped(scope).where(projectHandovers, eq(projectHandovers.salesOrderId, order.id)));
      if (existing.length > 0) {
        throw conflict('handover_exists', 'The sales order already has a handover');
      }
      const inserted = await tx
        .insert(projectHandovers)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          salesOrderId: order.id,
          customerPartyId: order.customerPartyId,
          quotationId: order.quotationId,
          checklist: [],
          createdBy: actor.kind === 'user' ? actor.id : null,
        })
        .returning();
      const row = inserted[0];
      if (row === undefined) throw new Error('handover insert returned no row');
      await this.audit.record(tx, {
        action: 'project.handover.created',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        after: snapshot(row),
        meta: { salesOrderId: order.id },
      });
      return toDto(row);
    });
  }

  /** Replaces the checklist and (when named) the proposed PM; only while draft or returned (H4). */
  async save(id: string, input: SaveHandoverBody): Promise<HandoverDto> {
    const body = parseOr400(SaveHandoverBodySchema, input);
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.write');
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await this.lockHandover(tx, scope, id);
      assertOnHandover(p, 'project.handover.write', await this.ownersOfHandover(tx, scope, row));
      if (!EDITABLE.includes(row.status)) throw notEditable();
      if (row.version !== body.expectedVersion) throw staleVersion();
      const proposed =
        body.proposedProjectManagerUserId === undefined
          ? row.proposedProjectManagerUserId
          : body.proposedProjectManagerUserId;
      if (proposed !== null && proposed !== row.proposedProjectManagerUserId) {
        await this.assertActiveStaff(tx, scope, proposed);
      }
      const updated = await updateVersioned(tx, projectHandovers, row.id, row.version, {
        checklist: body.checklist,
        proposedProjectManagerUserId: proposed,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'project.handover.saved',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: snapshot(row),
        after: snapshot(updated),
      });
      return toDto(updated);
    });
  }

  /**
   * Draft or returned -> submitted. H1: every checklist item filled (422 handover_incomplete with `missing`);
   * H2: the commercial_terms entry names at least one document (422 handover_evidence_required) and every document
   * of the checklist is a live, non-infected document of this entity (422 invalid_evidence_document); H3: a
   * proposed PM (422 project_manager_required) who is an active staff member of this entity. The checklist is frozen
   * from here on. The proposed PM gets a bell notice.
   */
  async submit(id: string, body: { expectedVersion: number }): Promise<HandoverDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.submit');
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await this.lockHandover(tx, scope, id);
      assertOnHandover(p, 'project.handover.submit', await this.ownersOfHandover(tx, scope, row));
      if (!EDITABLE.includes(row.status)) throw notEditable();
      if (row.version !== body.expectedVersion) throw staleVersion();
      const checklist = checklistOf(row);
      const missing = missingHandoverItems(checklist);
      if (missing.length > 0) {
        throw unprocessable('handover_incomplete', 'Every checklist item must be filled in', {
          missing,
        });
      }
      const commercial = checklist.find((e) => e.item === 'commercial_terms');
      if (commercial === undefined || commercial.documentIds.length === 0) {
        throw unprocessable(
          'handover_evidence_required',
          'The commercial terms need at least one supporting document',
        );
      }
      await assertLiveCleanDocuments(
        tx,
        scope,
        checklist.flatMap((e) => e.documentIds),
      );
      const pm = row.proposedProjectManagerUserId;
      if (pm === null) {
        throw unprocessable('project_manager_required', 'Propose a Project Manager first');
      }
      await this.assertActiveStaff(tx, scope, pm);
      const updated = await updateVersioned(tx, projectHandovers, row.id, row.version, {
        status: 'submitted',
        submittedAt: now,
        submittedBy: p.userId,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'project.handover.submitted',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: snapshot(row),
        after: snapshot(updated),
      });
      await this.notify?.notifyUser(tx, {
        userId: pm,
        title: 'A handover waits for you',
        body: 'A sales order was handed over to you; accept it or return it with a reason.',
        link: `/handovers/${row.id}`,
        dedupeKey: `project.handover.submitted:${row.id}:${updated.version}`,
      });
      return toDto(updated);
    });
  }

  /**
   * The proposed PM accepts or returns a submitted handover (H5, H6, H8). Return: reason, return_count + 1, and at
   * the second return (handoverNeedsEscalation) escalated_at and a notice to PMO and the Operations Head. Accept:
   * the Draft project (lifecycle.createProjectRows) and the accepted handover naming it, in one transaction;
   * idempotent on `idempotencyKey`, so a replay returns the same project. Either way the submitter is notified.
   */
  async decide(
    id: string,
    input: DecideHandoverBody,
    idempotencyKey: string,
  ): Promise<HandoverDto> {
    const body = parseOr400(DecideHandoverBodySchema, input);
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.decide');
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await this.lockHandover(tx, scope, id);
      assertOnHandover(p, 'project.handover.decide', await this.ownersOfHandover(tx, scope, row));
      if (row.proposedProjectManagerUserId !== p.userId) {
        throw new ForbiddenException({
          code: 'not_assigned_project_manager',
          message: 'Only the proposed Project Manager may accept or return the handover',
        });
      }
      const result = await withIdempotency(
        tx,
        {
          command: body.decision === 'accept' ? HANDOVER_ACCEPT_COMMAND : HANDOVER_RETURN_COMMAND,
          key: idempotencyKey,
          body: { handoverId: row.id, ...body },
        },
        async () => {
          if (row.status !== 'submitted') throw notSubmitted();
          if (row.version !== body.expectedVersion) throw staleVersion();
          const updated =
            body.decision === 'accept'
              ? await this.accept(tx, scope, actor, row, p.userId, now)
              : await this.returnHandover(tx, row, p.userId, body.reason, now);
          return { status: 200, response: toDto(updated) };
        },
      );
      return result.response;
    });
  }

  /** H7: PMO, Management or the Founder (project.reassign_pm) name another PM while submitted or returned. */
  async reassignProjectManager(
    id: string,
    body: { expectedVersion: number; projectManagerUserId: string; reason: string },
  ): Promise<HandoverDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.reassign_pm');
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await this.lockHandover(tx, scope, id);
      assertOnHandover(p, 'project.reassign_pm', await this.ownersOfHandover(tx, scope, row));
      if (!REASSIGNABLE.includes(row.status)) {
        throw conflict(
          'handover_not_reassignable',
          'The Project Manager can be changed only while the handover is submitted or returned',
        );
      }
      if (row.version !== body.expectedVersion) throw staleVersion();
      if (row.proposedProjectManagerUserId === body.projectManagerUserId) {
        throw conflict(
          'project_manager_unchanged',
          'This person is already the proposed Project Manager',
        );
      }
      await this.assertActiveStaff(tx, scope, body.projectManagerUserId);
      const updated = await updateVersioned(tx, projectHandovers, row.id, row.version, {
        proposedProjectManagerUserId: body.projectManagerUserId,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'project.handover.pm_reassigned',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: snapshot(row),
        after: snapshot(updated),
        meta: { reason: body.reason },
      });
      if (updated.status === 'submitted') {
        await this.notify?.notifyUser(tx, {
          userId: body.projectManagerUserId,
          title: 'A handover waits for you',
          body: `A handover was passed to you: ${body.reason}`,
          link: `/handovers/${row.id}`,
          dedupeKey: `project.handover.pm_reassigned:${row.id}:${updated.version}`,
        });
      }
      return toDto(updated);
    });
  }

  // ------------------------------------------------------------------------------------------- reads

  async get(id: string): Promise<HandoverDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.read');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(projectHandovers)
          .where(scoped(scope).where(projectHandovers, eq(projectHandovers.id, id)));
        const row = rows[0];
        if (row === undefined) throw notFound();
        const owners = await this.ownersOfHandover(tx, scope, row);
        if (!canOnHandover(p, 'project.handover.read', owners).allowed) throw notFound();
        return toDto(row);
      },
      READ_ONLY,
    );
  }

  /** Newest first. A caller whose read grant is narrower than `all` sees the handovers they own (X3). */
  async list(filter: HandoverListFilter = {}): Promise<HandoverList> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.handover.read');
    const h = projectHandovers;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const conds: SQL[] = [];
        if (filter.status !== undefined) conds.push(eq(h.status, filter.status));
        if (filter.salesOrderId !== undefined) conds.push(eq(h.salesOrderId, filter.salesOrderId));
        if (p.grants.get('project.handover.read') !== 'all') {
          conds.push(eq(quotations.ownerUserId, p.userId));
        }
        const where = scoped(scope).where(h, conds.length > 0 ? and(...conds) : undefined);
        const base = tx
          .select({ handover: h })
          .from(h)
          .innerJoin(
            salesOrders,
            and(
              eq(salesOrders.tenantId, h.tenantId),
              eq(salesOrders.organizationId, h.organizationId),
              eq(salesOrders.id, h.salesOrderId),
            ),
          )
          .leftJoin(
            quotations,
            and(
              eq(quotations.tenantId, h.tenantId),
              eq(quotations.organizationId, h.organizationId),
              eq(quotations.id, salesOrders.quotationId),
            ),
          )
          .where(where);
        const rows = await base
          .orderBy(desc(h.createdAt), desc(h.id))
          .limit(filter.limit ?? 50)
          .offset(filter.offset ?? 0);
        const counted = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(h)
          .innerJoin(
            salesOrders,
            and(
              eq(salesOrders.tenantId, h.tenantId),
              eq(salesOrders.organizationId, h.organizationId),
              eq(salesOrders.id, h.salesOrderId),
            ),
          )
          .leftJoin(
            quotations,
            and(
              eq(quotations.tenantId, h.tenantId),
              eq(quotations.organizationId, h.organizationId),
              eq(quotations.id, salesOrders.quotationId),
            ),
          )
          .where(where);
        return { items: rows.map((r) => toDto(r.handover)), total: counted[0]?.n ?? 0 };
      },
      READ_ONLY,
    );
  }

  // ------------------------------------------------------------------------------------------- internals

  /** The accept effects, in the caller's transaction (the handover is locked): project, then the handover. */
  private async accept(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    row: HandoverRow,
    userId: string,
    now: Date,
  ): Promise<HandoverRow> {
    const order = await this.loadOrder(tx, scope, row.salesOrderId);
    if (order === undefined) throw orderNotFound();
    const pm = row.proposedProjectManagerUserId;
    if (pm === null)
      throw unprocessable('project_manager_required', 'Propose a Project Manager first');
    const customerPartyId = row.customerPartyId;
    if (customerPartyId === null) throw new Error('handover customer is null');
    const checklist = checklistOf(row);
    const customerName = await this.customerNameOf(tx, scope, customerPartyId);
    const label = order.number ?? 'sales order';
    const project = await this.lifecycle.createProjectRows(tx, scope, actor, {
      name: customerName === null ? `Project for ${label}` : `${customerName} - ${label}`,
      type: HANDOVER_PROJECT_TYPE,
      origin: 'handover',
      customerPartyId,
      salesOrderId: row.salesOrderId,
      quotationId: row.quotationId,
      handoverId: row.id,
      manualReason: null,
      projectManagerUserId: pm,
      scope: checklist.find((e) => e.item === 'scope')?.content ?? '',
      currency: order.currency,
      fxRate: order.fxRate,
      contractValue: order.total,
      contractValueNpr: order.amountNpr,
    });
    const updated = await updateVersioned(tx, projectHandovers, row.id, row.version, {
      status: 'accepted',
      projectId: project.id,
      decidedAt: now,
      decidedBy: userId,
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'project.handover.accepted',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
      meta: { projectId: project.id, projectCode: project.code },
    });
    if (row.submittedBy !== null) {
      await this.notify?.notifyUser(tx, {
        userId: row.submittedBy,
        title: `Handover accepted: ${project.code}`,
        body: `${project.name} was created from your handover.`,
        link: `/handovers/${row.id}`,
        dedupeKey: `project.handover.accepted:${row.id}`,
      });
    }
    return updated;
  }

  private async returnHandover(
    tx: DbTransaction,
    row: HandoverRow,
    userId: string,
    reason: string,
    now: Date,
  ): Promise<HandoverRow> {
    const count = row.returnCount + 1;
    const escalate = handoverNeedsEscalation(count);
    const updated = await updateVersioned(tx, projectHandovers, row.id, row.version, {
      status: 'returned',
      returnReason: reason,
      returnCount: count,
      decidedAt: now,
      decidedBy: userId,
      ...(escalate ? { escalatedAt: row.escalatedAt ?? now } : {}),
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'project.handover.returned',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
      meta: { reason, returnCount: count, escalated: escalate },
    });
    if (row.submittedBy !== null) {
      await this.notify?.notifyUser(tx, {
        userId: row.submittedBy,
        title: 'Handover returned',
        body: `The Project Manager returned the handover: ${reason}`,
        link: `/handovers/${row.id}`,
        dedupeKey: `project.handover.returned:${row.id}:${count}`,
      });
    }
    if (escalate) {
      for (const role of ['pmo', 'operations_head'] as const) {
        await this.notify?.notifyRole(tx, role, {
          title: 'Handover returned again',
          body: `A handover was returned ${count} times: ${reason}`,
          link: `/handovers/${row.id}`,
          dedupeKey: `project.handover.escalated:${row.id}:${count}`,
        });
      }
    }
    return updated;
  }

  /** Locks the handover FOR NO KEY UPDATE (before the transaction's first audited write); 404 when absent. */
  private async lockHandover(tx: DbTransaction, scope: TxScope, id: string): Promise<HandoverRow> {
    const rows = await tx
      .select()
      .from(projectHandovers)
      .where(scoped(scope).where(projectHandovers, eq(projectHandovers.id, id)))
      .for('no key update');
    const row = rows[0];
    if (row === undefined) throw notFound();
    return row;
  }

  private async loadOrder(
    tx: DbTransaction,
    scope: TxScope,
    salesOrderId: string,
  ): Promise<OrderRow | undefined> {
    const rows = await tx
      .select()
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, salesOrderId)));
    return rows[0];
  }

  private async ownersOf(
    tx: DbTransaction,
    scope: TxScope,
    order: OrderRow,
  ): Promise<HandoverOwners> {
    const [q] = await tx
      .select({ ownerUserId: quotations.ownerUserId })
      .from(quotations)
      .where(scoped(scope).where(quotations, eq(quotations.id, order.quotationId)))
      .limit(1);
    return {
      tenantId: order.tenantId,
      organizationId: order.organizationId,
      quotationOwnerUserId: q?.ownerUserId ?? null,
    };
  }

  private async ownersOfHandover(
    tx: DbTransaction,
    scope: TxScope,
    row: HandoverRow,
  ): Promise<HandoverOwners> {
    const order = await this.loadOrder(tx, scope, row.salesOrderId);
    if (order === undefined) throw notFound();
    return this.ownersOf(tx, scope, order);
  }

  private async customerNameOf(
    tx: DbTransaction,
    scope: TxScope,
    customerPartyId: string,
  ): Promise<string | null> {
    const r = await tx.execute<{ legal_name: string }>(
      sql`SELECT legal_name FROM app.customers WHERE tenant_id = ${scope.tenantId} AND id = ${customerPartyId}`,
    );
    const name = r.rows[0]?.legal_name?.trim();
    return name === undefined || name.length === 0 ? null : name;
  }

  /** The proposed PM must be an active staff member of this entity (the lifecycle service's rule). */
  private async assertActiveStaff(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<void> {
    const rows = await tx.execute<{ ok: number }>(
      sql`SELECT 1 AS ok FROM app.user_entities ue
            JOIN app.users u ON u.tenant_id = ue.tenant_id AND u.id = ue.user_id
           WHERE ue.tenant_id = ${scope.tenantId} AND ue.organization_id = ${scope.organizationId}
             AND ue.user_id = ${userId} AND u.status = 'active'`,
    );
    if (rows.rows.length === 0) {
      throw unprocessable(
        'invalid_project_manager',
        'The Project Manager must be an active staff member of this entity',
      );
    }
  }
}

/**
 * Every id is a document of this entity that is not removed and whose newest non-rejected version is not infected.
 * Copied from sales-orders/delivery-billing.ts (not exported there), the same X8 rule; one 422 for each failure, so
 * nothing is learned about files of another entity. Ids are compared in canonical (lowercase) form: Postgres reads
 * a uuid in any case and returns it lowercase, so a mixed-case id must not slip past the version check.
 */
async function assertLiveCleanDocuments(
  tx: DbTransaction,
  scope: TxScope,
  documentIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(documentIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return;
  const live = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      scoped(scope).where(documents, and(inArray(documents.id, ids), isNull(documents.removedAt))),
    );
  const liveIds = new Set(live.map((d) => d.id.toLowerCase()));
  if (!ids.every((id) => liveIds.has(id))) throw invalidEvidence();
  const versions = await tx
    .select({
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      status: documentVersions.status,
    })
    .from(documentVersions)
    .where(scoped(scope).where(documentVersions, inArray(documentVersions.documentId, ids)));
  const byDocument = new Map<string, typeof versions>();
  for (const v of versions) {
    const key = v.documentId.toLowerCase();
    byDocument.set(key, [...(byDocument.get(key) ?? []), v]);
  }
  for (const id of ids) {
    const newest = newestNonRejected(byDocument.get(id) ?? []);
    if (newest?.status === 'infected') throw invalidEvidence();
  }
}
