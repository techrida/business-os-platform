// Milestones and their deliverables (US-207, US-218, D-P5-06), and the customer sign-off P5-U7's portal records.
// Every write locks the project row first (0224's lock order) through withPmTx; reads run READ_ONLY. A milestone is
// internal until someone shows it (`customerVisible` defaults to false in the contract). A milestone that takes a
// customer sign-off, or bills a schedule line (which always takes one), becomes `accepted` only by that sign-off,
// because acceptance is what the line's invoice rests on; staff may accept only one that takes neither. Nobody
// changes an accepted milestone.
import {
  type CreateMilestoneBody,
  type DeliverableDto,
  MarkBillableFromDeliverySchema,
  type MilestoneDto,
  type UpdateMilestoneBody,
} from '@bos/contracts';
import { billingScheduleLines, projectDeliverables, projectMilestones, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { type DbTransaction, READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import { assertProjectEditable, assertProjectReach, loadProject, lockProject } from '../pm-access';
import { notFound, staleVersion, unprocessable } from '../pm-errors';
import { withPmTx } from '../pm-tx';
import { PmCaller } from '../pm.caller';
import { DELIVERY_BILLING_PORT, type DeliveryBillingPort } from './delivery-billing.port';
import { checkProjectDocument } from './project-document.check';

type MilestoneRow = typeof projectMilestones.$inferSelect;
type DeliverableRow = typeof projectDeliverables.$inferSelect;

const SCHEDULE_LINE_UNIQUE = 'project_milestones_tenant_org_schedule_line_unique';

export interface MilestoneSignoff {
  milestoneId: string;
  /** The signed acceptance evidence: a file of the milestone's project or its work items, newest version clean. */
  signoffDocumentId: string;
  /** `app.users.id` of whoever signed (the portal customer user). */
  actorUserId: string;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const pg = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (pg.code === '23505') return pg.constraint === constraint;
    current = pg.cause;
  }
  return false;
}

function scheduleLineTaken() {
  return unprocessable(
    'salesOrderScheduleLineSeq',
    'schedule_line_taken',
    'Another milestone already bills this schedule line.',
  );
}

function toDeliverableDto(row: DeliverableRow): DeliverableDto {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    dueDate: row.dueDate,
    status: row.status,
    documentIds: row.documentIds,
  };
}

function toMilestoneDto(row: MilestoneRow, deliverables: readonly DeliverableRow[]): MilestoneDto {
  return {
    id: row.id,
    projectId: row.projectId,
    seq: row.seq,
    title: row.title,
    description: row.description,
    dueDate: row.dueDate,
    status: row.status,
    customerVisible: row.customerVisible,
    requiresCustomerSignOff: row.requiresCustomerSignOff,
    salesOrderScheduleLineSeq: row.salesOrderScheduleLineSeq,
    billableMarkedAt: row.billableMarkedAt === null ? null : row.billableMarkedAt.toISOString(),
    deliverables: deliverables.filter((d) => d.milestoneId === row.id).map(toDeliverableDto),
    version: row.version,
  };
}

async function deliverablesOf(
  tx: DbTransaction,
  scope: TxScope,
  milestoneIds: readonly string[],
): Promise<DeliverableRow[]> {
  if (milestoneIds.length === 0) return [];
  return (
    tx
      .select()
      .from(projectDeliverables)
      .where(
        scoped(scope).where(
          projectDeliverables,
          inArray(projectDeliverables.milestoneId, [...milestoneIds]),
        ),
      )
      // The table has no position column and deliverables made in one request share created_at, so order by what a
      // delivery list shows first: the earliest due date, undated last, then title.
      .orderBy(
        sql`${projectDeliverables.dueDate} ASC NULLS LAST`,
        asc(projectDeliverables.title),
        asc(projectDeliverables.id),
      )
  );
}

async function withDeliverables(
  tx: DbTransaction,
  scope: TxScope,
  row: MilestoneRow,
): Promise<MilestoneDto> {
  return toMilestoneDto(row, await deliverablesOf(tx, scope, [row.id]));
}

/** The milestone row locked for the rest of the transaction; call only after lockProject (parent first). */
async function lockMilestone(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
  milestoneId: string,
): Promise<MilestoneRow> {
  const [row] = await tx
    .select()
    .from(projectMilestones)
    .where(
      scoped(scope).where(
        projectMilestones,
        and(eq(projectMilestones.projectId, projectId), eq(projectMilestones.id, milestoneId)),
      ),
    )
    .for('no key update');
  if (row === undefined) throw notFound('Milestone');
  return row;
}

@Injectable()
export class PmMilestonesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
    @Optional()
    @Inject(DELIVERY_BILLING_PORT)
    private readonly billing?: DeliveryBillingPort,
  ) {}

  async list(projectId: string): Promise<{ items: MilestoneDto[] }> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await loadProject(tx, scope, projectId);
        await assertProjectReach(tx, scope, principal, 'project.read', project, {
          onDeny: 'not_found',
        });
        const rows = await tx
          .select()
          .from(projectMilestones)
          .where(scoped(scope).where(projectMilestones, eq(projectMilestones.projectId, projectId)))
          .orderBy(asc(projectMilestones.seq));
        const deliverables = await deliverablesOf(
          tx,
          scope,
          rows.map((r) => r.id),
        );
        return { items: rows.map((row) => toMilestoneDto(row, deliverables)) };
      },
      READ_ONLY,
    );
  }

  async get(projectId: string, milestoneId: string): Promise<MilestoneDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await loadProject(tx, scope, projectId);
        await assertProjectReach(tx, scope, principal, 'project.read', project, {
          onDeny: 'not_found',
        });
        const [row] = await tx
          .select()
          .from(projectMilestones)
          .where(
            scoped(scope).where(
              projectMilestones,
              and(
                eq(projectMilestones.projectId, projectId),
                eq(projectMilestones.id, milestoneId),
              ),
            ),
          );
        if (row === undefined) throw notFound('Milestone');
        return withDeliverables(tx, scope, row);
      },
      READ_ONLY,
    );
  }

  async create(projectId: string, body: CreateMilestoneBody): Promise<MilestoneDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        await assertProjectReach(tx, scope, principal, 'project.milestone.write', project, {
          onDeny: 'forbidden',
        });
        assertProjectEditable(project);

        const lineSeq = body.salesOrderScheduleLineSeq ?? null;
        let salesOrderId: string | null = null;
        if (lineSeq !== null && !body.requiresCustomerSignOff) {
          // Only a customer sign-off marks the line billable, so a billing milestone without one could never bill.
          throw unprocessable(
            'requiresCustomerSignOff',
            'billing_needs_customer_sign_off',
            'A milestone that bills a schedule line needs the customer to sign it off.',
          );
        }
        if (lineSeq !== null) {
          if (project.salesOrderId === null) {
            throw unprocessable(
              'salesOrderScheduleLineSeq',
              'project_has_no_sales_order',
              'This project has no sales order, so a milestone cannot bill a schedule line.',
            );
          }
          salesOrderId = project.salesOrderId;
          // Bound to the project's own order: a seq that exists only on another order is not found here.
          const [line] = await tx
            .select({ seq: billingScheduleLines.seq, trigger: billingScheduleLines.trigger })
            .from(billingScheduleLines)
            .where(
              scoped(scope).where(
                billingScheduleLines,
                and(
                  eq(billingScheduleLines.salesOrderId, salesOrderId),
                  eq(billingScheduleLines.seq, lineSeq),
                ),
              ),
            );
          if (line === undefined) {
            throw unprocessable(
              'salesOrderScheduleLineSeq',
              'schedule_line_not_found',
              "This schedule line is not on the project's sales order.",
            );
          }
          // C22: a T&M order's time line is billed from approved hours, so a sign-off must never make it billable.
          if (line.trigger === 'time') {
            throw unprocessable(
              'salesOrderScheduleLineSeq',
              'schedule_line_is_time',
              'This line is billed from approved hours, so a milestone cannot bill it.',
            );
          }
          const [taken] = await tx
            .select({ id: projectMilestones.id })
            .from(projectMilestones)
            .where(
              scoped(scope).where(
                projectMilestones,
                and(
                  eq(projectMilestones.salesOrderId, salesOrderId),
                  eq(projectMilestones.salesOrderScheduleLineSeq, lineSeq),
                ),
              ),
            );
          if (taken !== undefined) throw scheduleLineTaken();
        }

        // Race-free under the project lock; the unique constraint backs it.
        const [next] = await tx
          .select({ seq: sql<number>`COALESCE(MAX(${projectMilestones.seq}), 0) + 1` })
          .from(projectMilestones)
          .where(
            scoped(scope).where(projectMilestones, eq(projectMilestones.projectId, projectId)),
          );
        const [row] = await tx
          .insert(projectMilestones)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            projectId,
            seq: Number(next?.seq ?? 1),
            title: body.title,
            description: body.description ?? null,
            dueDate: body.dueDate ?? null,
            customerVisible: body.customerVisible,
            requiresCustomerSignOff: body.requiresCustomerSignOff,
            salesOrderId,
            salesOrderScheduleLineSeq: lineSeq,
            billingStatus: lineSeq === null ? 'not_billing' : 'pending',
          })
          .returning();
        if (row === undefined) throw new Error('pm milestones: the insert returned no row');

        if (body.deliverables.length > 0) {
          await tx.insert(projectDeliverables).values(
            body.deliverables.map((d) => ({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              projectId,
              milestoneId: row.id,
              title: d.title,
              description: d.description ?? null,
              dueDate: d.dueDate ?? null,
            })),
          );
        }
        return withDeliverables(tx, scope, row);
      });
    } catch (error) {
      // Another project of the same order (or a writer outside this lock) took the line first.
      if (isUniqueViolation(error, SCHEDULE_LINE_UNIQUE)) throw scheduleLineTaken();
      throw error;
    }
  }

  async update(
    projectId: string,
    milestoneId: string,
    body: UpdateMilestoneBody,
  ): Promise<MilestoneDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'project.milestone.write', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);
      const current = await lockMilestone(tx, scope, projectId, milestoneId);

      // Checked before the version: a client holding an old copy of an accepted milestone learns why, not just
      // that it is stale.
      if (current.status === 'accepted') {
        throw unprocessable(
          'status',
          'milestone_accepted',
          'The customer accepted this milestone; it can no longer be changed.',
        );
      }
      // Staff may accept only a milestone that asks no customer sign-off and bills nothing; anything else is
      // accepted by the customer's signed evidence, which is what an invoice rests on.
      const needsSignOff =
        current.requiresCustomerSignOff || current.salesOrderScheduleLineSeq !== null;
      if (body.status === 'accepted' && needsSignOff) {
        throw unprocessable(
          'status',
          'accepted_only_by_sign_off',
          'A milestone becomes accepted only when the customer signs it off.',
        );
      }
      // A cancelled milestone is reopened first; accepting it straight away would skip the delivery it never had.
      if (body.status === 'accepted' && current.status === 'cancelled') {
        throw unprocessable(
          'status',
          'milestone_cancelled',
          'This milestone was cancelled; reopen it before accepting it.',
        );
      }
      if (current.version !== body.expectedVersion) throw staleVersion('milestone');

      const [row] = await tx
        .update(projectMilestones)
        .set({
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.dueDate === undefined ? {} : { dueDate: body.dueDate }),
          ...(body.customerVisible === undefined ? {} : { customerVisible: body.customerVisible }),
          ...(body.status === undefined ? {} : { status: body.status }),
          version: current.version + 1,
          updatedAt: sql`now()`,
        })
        .where(scoped(scope).where(projectMilestones, eq(projectMilestones.id, current.id)))
        .returning();
      if (row === undefined) throw notFound('Milestone');
      return withDeliverables(tx, scope, row);
    });
  }

  /**
   * Records the customer's sign-off of a milestone, in the CALLER's transaction (P5-U7's portal route opens it and
   * has already checked that the customer may sign this project off). Idempotent: the same document again returns
   * the accepted milestone without a second billing call. A billing milestone with no DeliveryBillingPort bound
   * throws before anything is written, so the caller's transaction rolls back rather than accept a milestone whose
   * line was never marked billable. The evidence must be a file of this project (or one of its work items) whose
   * newest version is clean.
   *
   * Caller contract. This locks the project row, then the milestone (0224's parent-first order), and the port then
   * writes the sales order side in the same transaction. So the caller must either call it before the
   * transaction's first audited write, or lock this milestone's project itself first; and it must retry the WHOLE
   * transaction on a deadlock (40P01, as withPmTx does), never just this call: after 40P01 the transaction is dead.
   * Rolling the transaction back undoes the acceptance and the billable mark together.
   */
  async recordMilestoneCustomerSignoff(
    tx: DbTransaction,
    scope: TxScope,
    input: MilestoneSignoff,
  ): Promise<MilestoneDto> {
    // Plain read for the project id only: every decision below is made on the row locked after the project.
    const [found] = await tx
      .select({ projectId: projectMilestones.projectId })
      .from(projectMilestones)
      .where(scoped(scope).where(projectMilestones, eq(projectMilestones.id, input.milestoneId)));
    if (found === undefined) throw notFound('Milestone');
    const project = await lockProject(tx, scope, found.projectId);
    const milestone = await lockMilestone(tx, scope, project.id, input.milestoneId);

    if (milestone.status === 'accepted') {
      if (milestone.signOffDocumentId === input.signoffDocumentId) {
        return withDeliverables(tx, scope, milestone);
      }
      throw unprocessable(
        'signoffDocumentId',
        'milestone_accepted',
        'This milestone was already signed off with another document.',
      );
    }
    assertProjectEditable(project);
    if (milestone.status === 'cancelled') {
      throw unprocessable('milestoneId', 'milestone_cancelled', 'This milestone was cancelled.');
    }
    if (!milestone.customerVisible) {
      throw unprocessable(
        'milestoneId',
        'milestone_not_customer_visible',
        'This milestone is not shown to the customer.',
      );
    }
    if (!milestone.requiresCustomerSignOff) {
      throw unprocessable(
        'milestoneId',
        'sign_off_not_required',
        'This milestone does not take a customer sign-off.',
      );
    }
    if (milestone.status !== 'delivered') {
      throw new ConflictException({
        code: 'milestone_not_delivered',
        message: 'This milestone is not delivered yet. The project team marks it delivered first.',
      });
    }

    // Before the port: a refused document must leave both the milestone and the schedule line untouched.
    const evidence = await checkProjectDocument(tx, scope, project.id, input.signoffDocumentId);
    if (evidence === 'not_in_project') {
      throw unprocessable(
        'signoffDocumentId',
        'sign_off_document_not_in_project',
        'The signed document is not a file of this project or one of its work items.',
      );
    }
    if (evidence === 'not_clean') {
      throw unprocessable(
        'signoffDocumentId',
        'sign_off_document_not_clean',
        'The newest version of the signed document is unavailable.',
      );
    }

    const bills = milestone.salesOrderId !== null && milestone.salesOrderScheduleLineSeq !== null;
    if (bills) {
      if (this.billing === undefined) {
        throw new Error(
          'pm milestones: no DeliveryBillingPort is bound, so a billing milestone cannot be signed off',
        );
      }
      const payload = MarkBillableFromDeliverySchema.parse({
        salesOrderId: milestone.salesOrderId,
        scheduleLineSeq: milestone.salesOrderScheduleLineSeq,
        projectId: project.id,
        milestoneId: milestone.id,
        trigger: 'milestone_sign_off',
        evidenceDocumentIds: [input.signoffDocumentId],
        waiverApprovalRequestId: null,
        idempotencyKey: `milestone-sign-off:${milestone.id}`,
      });
      await this.billing.markBillableFromDelivery(tx, payload, input.actorUserId, scope);
    }

    const [row] = await tx
      .update(projectMilestones)
      .set({
        status: 'accepted',
        signedOffAt: sql`now()`,
        signedOffBy: input.actorUserId,
        signOffDocumentId: input.signoffDocumentId,
        // One statement with the status: project_milestones_billable_check ties the two columns together.
        ...(bills ? { billingStatus: 'billable' as const, billableMarkedAt: sql`now()` } : {}),
        version: milestone.version + 1,
        updatedAt: sql`now()`,
      })
      .where(scoped(scope).where(projectMilestones, eq(projectMilestones.id, milestone.id)))
      .returning();
    if (row === undefined) throw notFound('Milestone');
    return withDeliverables(tx, scope, row);
  }
}
