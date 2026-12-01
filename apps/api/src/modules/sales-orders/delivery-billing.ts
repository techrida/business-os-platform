// Delivery billing (P5-U3, D-P5-06): the seam the projects module calls when a customer sign-off (UAT or milestone)
// or an approved critical-finding waiver makes a schedule line billable. No HTTP route: the caller is another module
// running its own transaction, so this runs in the caller's `tx` (no withTx) and never retries; a deadlock (40P01)
// is the caller's to retry with the whole transaction.
// Serves the NFRs:
// - "no double effects": withIdempotency on the caller's key; a replay with the same body returns the first answer
//   without a second version bump, audit row or notice, and a second key on a line already billable is 409;
// - "lock order": the sales order, then its schedule line (LedgerService.lockForMoneyCommand), as markBillable and
//   InvoiceDraftingService.draftFromSchedule take them;
// - "deny by default": every read is scoped to the transaction's entity, so another entity's order, line, evidence
//   or waiver is a 404 / 422.
// Departure (X8, named in the PR): evidence here is any live, non-infected document of this entity, looser than
// markBillable's assertEvidenceDocument owner rules, because the projects module files sign-off evidence under its
// own records (milestones, UAT sessions), not under the order.
// Finance gets a bell notice (role `finance`, link /sales-orders/:id); no invoice is drafted here. The notice rows are
// written in the caller's tx; there is no e-mail, so no outbox nudge is needed after the commit.
import { MarkBillableFromDeliverySchema, type MarkBillableFromDelivery } from '@bos/contracts';
import {
  approvalRequests,
  billingScheduleLines,
  documents,
  documentVersions,
  salesOrders,
  scoped,
  uatSessions,
  uatWaivers,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import type { Actor, TxScope } from '../../platform/db/tx';
import { newestNonRejected } from '../../platform/documents/documents.service';
import type { NotifyService } from '../../platform/notify/notify.service';
import type { LedgerService } from '../ledger/ledger.service';

/** The idempotency command name: the projects module's key is unique within it. */
export const MARK_BILLABLE_FROM_DELIVERY_COMMAND = 'sales_order.mark_billable_from_delivery';
/** The approval document type whose approved request stands in for sign-off evidence (trigger `waiver_approved`). */
export const UAT_WAIVER_DOCUMENT_TYPE = 'uat_waiver';
const AUDIT_ENTITY = 'sales_orders';

export interface MarkBillableFromDeliveryResult {
  salesOrderId: string;
  scheduleLineSeq: number;
  status: 'billable';
  /** True when the key was used before with the same body: nothing was written this time. */
  replayed: boolean;
}

/** What the command needs from SalesOrdersService; `notify` is absent in tests that build the service by hand. */
export interface DeliveryBillingDeps {
  ledger: LedgerService;
  audit: AuditService;
  notify?: Pick<NotifyService, 'notifyRole'> | undefined;
  clock: () => Date;
}

type StoredResult = Omit<MarkBillableFromDeliveryResult, 'replayed'>;

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order or schedule line not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
const invalidEvidence = () =>
  unprocessable(
    'invalid_evidence_document',
    'An evidence file is not a live, clean document of this entity',
  );

/** created_by and the like are uuid FKs to app.users; a system or portal actor is recorded as NULL. */
const userIdOf = (actor: Actor): string | null => (actor.kind === 'user' ? actor.id : null);

function parseInput(input: unknown): MarkBillableFromDelivery {
  const parsed = MarkBillableFromDeliverySchema.safeParse(input);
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

/**
 * Marks the order's schedule line `scheduleLineSeq` billable from a delivery sign-off or an approved UAT waiver.
 * 400 for a body the contract refuses; 404 for an order or line outside the entity; 409 `sales_order_not_open` for an
 * order that is not confirmed, `schedule_line_not_planned` for a line that is not planned; 422
 * `invalid_evidence_document` for an evidence id that is not a live, non-infected document of this entity, 422
 * `waiver_not_approved` when the waiver trigger names no approved `uat_waiver` request of this entity whose waiver is
 * of `projectId`; 422 when the key
 * was used with another body. Works with any actor (staff, portal or system).
 */
export async function markBillableFromDelivery(
  deps: DeliveryBillingDeps,
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  raw: MarkBillableFromDelivery,
): Promise<MarkBillableFromDeliveryResult> {
  const input = parseInput(raw);
  const done = await withIdempotency<StoredResult>(
    tx,
    { command: MARK_BILLABLE_FROM_DELIVERY_COMMAND, key: input.idempotencyKey, body: input },
    async () => ({ status: 200, response: await markLine(deps, tx, scope, actor, input) }),
  );
  return { ...done.response, replayed: done.replayed };
}

async function markLine(
  deps: DeliveryBillingDeps,
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  input: MarkBillableFromDelivery,
): Promise<StoredResult> {
  const orderId = input.salesOrderId;
  const [peekOrder] = await tx
    .select({ id: salesOrders.id })
    .from(salesOrders)
    .where(scoped(scope).where(salesOrders, eq(salesOrders.id, orderId)));
  if (peekOrder === undefined) throw notFound();
  const [peekLine] = await tx
    .select({ id: billingScheduleLines.id })
    .from(billingScheduleLines)
    .where(
      scoped(scope).where(
        billingScheduleLines,
        and(
          eq(billingScheduleLines.salesOrderId, orderId),
          eq(billingScheduleLines.seq, input.scheduleLineSeq),
        ),
      ),
    );
  // Plan section 2 lock order: the sales order, then its schedule line (seq never renumbers, so the id stays).
  await deps.ledger.lockForMoneyCommand(tx, scope, [
    { rank: 'sales_order', ids: [orderId], table: salesOrders },
    ...(peekLine === undefined
      ? []
      : [{ rank: 'schedule_line' as const, ids: [peekLine.id], table: billingScheduleLines }]),
  ]);
  const [order] = await tx
    .select()
    .from(salesOrders)
    .where(scoped(scope).where(salesOrders, eq(salesOrders.id, orderId)));
  if (order === undefined) throw notFound();
  if (order.status !== 'confirmed') {
    throw conflict(
      'sales_order_not_open',
      `A ${order.status} sales order has no schedule line to mark`,
    );
  }
  if (peekLine === undefined) throw notFound();
  const [line] = await tx
    .select()
    .from(billingScheduleLines)
    .where(scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.id, peekLine.id)));
  if (line === undefined) throw notFound();
  if (line.status !== 'planned') {
    throw conflict(
      'schedule_line_not_planned',
      `This schedule line is ${line.status}; only a planned line can be marked billable`,
    );
  }
  await assertLiveCleanDocuments(tx, scope, input.evidenceDocumentIds);
  if (input.trigger === 'waiver_approved') {
    await assertApprovedWaiver(tx, scope, input.waiverApprovalRequestId, input.projectId);
  }

  const now = deps.clock();
  const evidenceDocumentId = input.evidenceDocumentIds[0] ?? null;
  await updateVersioned(tx, salesOrders, orderId, order.version, { updatedAt: now });
  const moved = await tx
    .update(billingScheduleLines)
    .set({
      status: 'billable',
      billableEvidenceDocumentId: evidenceDocumentId,
      billableMarkedBy: userIdOf(actor),
      billableMarkedAt: now,
      updatedAt: now,
      version: line.version + 1,
    })
    .where(
      scoped(scope).where(
        billingScheduleLines,
        and(
          eq(billingScheduleLines.id, line.id),
          eq(billingScheduleLines.status, 'planned'),
          eq(billingScheduleLines.version, line.version),
        ),
      ),
    )
    .returning({ id: billingScheduleLines.id });
  if (moved.length === 0) {
    throw conflict('schedule_line_not_planned', 'This schedule line was changed by someone else');
  }
  await deps.audit.record(tx, {
    action: 'sales_order.line_billable_from_delivery',
    entityType: AUDIT_ENTITY,
    entityId: orderId,
    before: { lineId: line.id, seq: line.seq, status: 'planned' },
    after: {
      lineId: line.id,
      seq: line.seq,
      status: 'billable',
      trigger: line.trigger,
      evidenceDocumentId,
      evidenceDocumentIds: input.evidenceDocumentIds,
      waiverApprovalRequestId: input.waiverApprovalRequestId,
    },
    meta: { projectId: input.projectId, milestoneId: input.milestoneId, trigger: input.trigger },
  });
  if (deps.notify !== undefined) {
    await deps.notify.notifyRole(tx, 'finance', {
      title: `${order.number ?? 'A sales order'}: "${line.label}" is ready to invoice`,
      body: `A delivery sign-off made schedule line ${line.seq} ("${line.label}") of ${order.number ?? 'this sales order'} billable. Draft its invoice when ready.`,
      link: `/sales-orders/${orderId}`,
      dedupeKey: `sales_order.delivery_billable:${line.id}`,
    });
  }
  return { salesOrderId: orderId, scheduleLineSeq: line.seq, status: 'billable' };
}

/**
 * Every id is a document of this entity that is not removed and whose newest non-rejected version is not infected
 * (a file with no version yet or still scanning passes: the invoice step keeps its own clean-file rule). One 422 for
 * each failure, so nothing is learned about files of another entity.
 */
async function assertLiveCleanDocuments(
  tx: DbTransaction,
  scope: TxScope,
  documentIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return;
  const live = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      scoped(scope).where(documents, and(inArray(documents.id, ids), isNull(documents.removedAt))),
    );
  if (live.length !== ids.length) throw invalidEvidence();
  const versions = await tx
    .select({
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      status: documentVersions.status,
    })
    .from(documentVersions)
    .where(scoped(scope).where(documentVersions, inArray(documentVersions.documentId, ids)));
  for (const id of ids) {
    const newest = newestNonRejected(versions.filter((v) => v.documentId === id));
    if (newest?.status === 'infected') throw invalidEvidence();
  }
}

/**
 * The waiver trigger stands on an APPROVED `uat_waiver` request of this entity (an approved request never changes)
 * whose waiver belongs to `projectId`: request.document_id -> uat_waivers.id -> its UAT session's project. A waiver of
 * another project is refused the same way, so nothing is learned about it.
 */
async function assertApprovedWaiver(
  tx: DbTransaction,
  scope: TxScope,
  requestId: string | null,
  projectId: string,
): Promise<void> {
  const refused = () =>
    unprocessable('waiver_not_approved', 'The waiver trigger needs an approved UAT waiver request');
  if (requestId === null) throw refused();
  const [request] = await tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .innerJoin(
      uatWaivers,
      and(
        eq(uatWaivers.tenantId, approvalRequests.tenantId),
        eq(uatWaivers.organizationId, approvalRequests.organizationId),
        eq(uatWaivers.id, approvalRequests.documentId),
      ),
    )
    .innerJoin(
      uatSessions,
      and(
        eq(uatSessions.tenantId, uatWaivers.tenantId),
        eq(uatSessions.organizationId, uatWaivers.organizationId),
        eq(uatSessions.id, uatWaivers.uatSessionId),
      ),
    )
    .where(
      scoped(scope).where(
        approvalRequests,
        and(
          eq(approvalRequests.id, requestId),
          eq(approvalRequests.documentType, UAT_WAIVER_DOCUMENT_TYPE),
          eq(approvalRequests.status, 'approved'),
          eq(uatSessions.projectId, projectId),
        ),
      ),
    );
  if (request === undefined) throw refused();
}
