import {
  changeRequestApprovalFacts,
  decimalToHundredths,
  requiresSignedAddendum,
  type ChangeRequestAssessment,
  type ChangeRequestDto,
  type CreateChangeRequestBody,
  type Permission,
  type PortalChangeRequest,
  type ProjectBudgetDraft,
} from '@bos/contracts';
import {
  documents,
  documentVersions,
  projectChangeRequests as requests,
  projects,
  quotations,
  salesOrders,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import {
  CHANGE_REQUEST_DOCUMENT_TYPE,
  CHANGE_REQUEST_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { ApprovalsService } from '../approvals/requests.service';
import { budgetLinesOf, budgetsOfProject } from '../projects/budget-writes';
import {
  lockProject,
  projectNotFound,
  withProjectTx,
  type ProjectRow,
} from '../projects/project-lock';
import { ProjectsCaller } from '../projects/projects.caller';
import { ProjectsLifecycleService } from '../projects/projects-lifecycle.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { drizzleTeamLookup } from '../pm/milestones/shared-documents/pm-document-owner.policies';
import {
  assertOpen,
  assertVersion,
  auditSnapshot,
  withoutCost,
  change,
  dto,
  invalid,
  lockCr,
  missing,
  notice,
  transition,
  type Cr,
} from './change-request-state';
import { changeRequestMarginImpactPct } from './margin-impact';
import { portalChangeRequest } from './portal-change-request';

type Submit = { expectedVersion: number; signedAddendumDocumentId?: string | null | undefined };
type Apply = {
  taxCodeId?: string | undefined;
  expectedVersion: number;
  descopeMode?: 'reduce_planned_lines' | 'credit_note' | undefined;
};
type Raised = Omit<CreateChangeRequestBody, 'documentIds'> & {
  requestedByUserId: string;
  documentIds?: readonly string[] | undefined;
} & ({ origin: 'staff' } | { origin: 'portal'; customerPartyId: string });

export function crVisibleTo(p: Principal, row: ChangeRequestDto): ChangeRequestDto {
  if (p.orgKind === 'staff' && can(p, 'project.cost.read').allowed) return row;
  return withoutCost(row);
}

async function reach(tx: DbTransaction, p: Principal, project: ProjectRow, action: Permission) {
  const ref = {
    tenantId: project.tenantId,
    organizationId: project.organizationId,
    ownerUserId: project.projectManagerUserId,
  };
  const onTeam = await drizzleTeamLookup(tx)(project, project.id, p.userId);
  if (!can(p, 'change_request.read', onTeam ? { ...ref, ownerUserId: p.userId } : ref).allowed)
    throw projectNotFound();
  if (action === 'change_request.read') return;
  const decision = can(p, action, ref);
  if (!decision.allowed)
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: decision.reason,
    });
}

async function evidence(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  ownerType: 'project_shared_document' | 'change_request',
  ownerId: string,
) {
  const [doc] = await tx
    .select()
    .from(documents)
    .where(scoped(scope).where(documents, eq(documents.id, id)));
  if (!doc || doc.removedAt || doc.ownerType !== ownerType || doc.ownerId !== ownerId)
    throw invalid('invalid_document', 'Document does not belong to the required owner');
  const [latest] = await tx
    .select({ status: documentVersions.status })
    .from(documentVersions)
    .where(scoped(scope).where(documentVersions, eq(documentVersions.documentId, id)))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  if (latest?.status !== 'clean')
    throw invalid('document_not_clean', 'The newest document version must be clean');
}

function fx(body: ChangeRequestAssessment, project: ProjectRow) {
  if (body.pricing === 'non_priced') return null;
  if (body.currency === 'NPR') return '1';
  const amount = new Dec(body.amount!),
    npr = new Dec(body.nprEquivalent!);
  const matches = (rate: string) => amount.mul(rate).toDecimalPlaces(2, Dec.ROUND_HALF_UP).eq(npr);
  if (body.currency === project.currency && matches(project.fxRate)) return project.fxRate;
  const rate = npr.div(amount).toDecimalPlaces(6, Dec.ROUND_HALF_UP);
  if (!rate.isFinite() || !rate.gt(0) || rate.gte('1000000000000') || !matches(rate.toFixed(6)))
    throw invalid('invalid_fx_rate', 'No representable exchange rate gives that NPR equivalent');
  return rate.toFixed(6);
}

@Injectable()
export class ChangeRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: ProjectsCaller,
    private readonly numbering: NumberingService,
    private readonly approvals: ApprovalsService,
    private readonly notify: NotifyService,
    private readonly lifecycle: ProjectsLifecycleService,
    private readonly orders: SalesOrdersService,
  ) {}

  private staff() {
    const caller = this.caller.current();
    if (caller.principal.orgKind !== 'staff')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    return caller;
  }
  private write<T>(
    id: string,
    action: Permission,
    fn: (
      tx: DbTransaction,
      scope: TxScope,
      actor: Actor,
      p: Principal,
      project: ProjectRow,
      cr: Cr,
    ) => Promise<T>,
  ) {
    const { scope, actor, principal: p } = this.staff();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project, cr } = await lockCr(tx, scope, id);
      await reach(tx, p, project, action);
      return fn(tx, scope, actor, p, project, cr);
    });
  }
  async submitChangeRequest(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: Extract<Raised, { origin: 'staff' }>,
  ): Promise<ChangeRequestDto>;
  async submitChangeRequest(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: Extract<Raised, { origin: 'portal' }>,
  ): Promise<PortalChangeRequest>;
  async submitChangeRequest(tx: DbTransaction, scope: TxScope, _actor: Actor, input: Raised) {
    const project = await lockProject(tx, scope, input.projectId);
    if (
      input.origin === 'portal' &&
      project.customerPartyId !== input.customerPartyId?.toLowerCase()
    )
      throw missing();
    assertOpen(project);
    const documentIds = [...new Set((input.documentIds ?? []).map((id) => id.toLowerCase()))];
    for (const id of [...documentIds].sort())
      await evidence(tx, scope, id, 'project_shared_document', project.id);
    const { number } = await this.numbering.issue(tx, 'CR', new Date());
    const [cr] = await tx
      .insert(requests)
      .values({
        ...scope,
        projectId: project.id,
        requestedBy: input.requestedByUserId,
        number,
        title: input.title,
        description: input.description,
        reason: input.reason,
        origin: input.origin,
        documentIds,
      })
      .returning();
    if (!cr) throw new Error('Change request insert returned no row');
    await this.audit.record(tx, {
      action: 'change_request.created',
      entityType: 'project_change_requests',
      entityId: cr.id,
      after: auditSnapshot(cr),
    });
    if (cr.requestedBy !== project.projectManagerUserId)
      await this.notify.notifyUser(tx, {
        ...notice(cr, 'submitted'),
        userId: project.projectManagerUserId,
      });
    const request = dto(cr);
    return input.origin === 'portal' ? portalChangeRequest(request) : request;
  }
  async create(body: CreateChangeRequestBody, key: string) {
    const { scope, actor, principal: p } = this.staff();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      await reach(tx, p, await lockProject(tx, scope, body.projectId), 'change_request.create');
      const result = await withIdempotency(
        tx,
        { command: 'change_request.create', key, body },
        async () => ({
          status: 201,
          response: await this.submitChangeRequest(tx, scope, actor, {
            ...body,
            origin: 'staff',
            requestedByUserId: p.userId,
          }),
        }),
      );
      return crVisibleTo(p, result.response);
    });
  }
  assess(id: string, body: ChangeRequestAssessment) {
    return this.write(id, 'change_request.assess', async (tx, scope, _actor, p, project, cr) => {
      assertOpen(project);
      if (cr.status !== 'submitted' && cr.status !== 'assessing')
        throw transition('Change request cannot be assessed in this status');
      assertVersion(cr, body.expectedVersion);
      if ('internalCostImpactNpr' in body || 'marginImpactPct' in body) {
        const access = can(p, 'project.cost.read');
        if (!access.allowed)
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Editing internal cost or margin requires project.cost.read',
            reason: access.reason,
          });
      }
      const {
        expectedVersion: _version,
        revisedQuotationId,
        internalCostImpactNpr,
        marginImpactPct: _typedMargin,
        ...assessment
      } = body;
      if (revisedQuotationId) {
        const [q] = await tx
          .select({ customer: quotations.customerPartyId })
          .from(quotations)
          .where(scoped(scope).where(quotations, eq(quotations.id, revisedQuotationId)));
        if (!q || q.customer !== project.customerPartyId)
          throw invalid(
            'invalid_revised_quotation',
            'Quotation must belong to the project customer',
          );
      }
      const marginImpactPct = changeRequestMarginImpactPct(
        body.nprEquivalent,
        internalCostImpactNpr === undefined ? cr.internalCostImpactNpr : internalCostImpactNpr,
      );
      const updated = await change(tx, this.audit, cr, 'assessed', {
        ...assessment,
        status: 'assessing',
        ...(revisedQuotationId !== undefined && { revisedQuotationId }),
        ...(internalCostImpactNpr !== undefined && { internalCostImpactNpr }),
        marginImpactPct,
        fxRate: fx(body, project),
        requiresSignedAddendum:
          body.nprEquivalent !== null && requiresSignedAddendum(body.nprEquivalent),
      });
      return crVisibleTo(p, dto(updated));
    });
  }
  private async addendum(tx: DbTransaction, scope: TxScope, cr: Cr, input: Submit) {
    const id =
      input.signedAddendumDocumentId === undefined
        ? cr.signedAddendumDocumentId
        : input.signedAddendumDocumentId;
    if (cr.requiresSignedAddendum && id === null)
      throw invalid('signed_addendum_required', 'A signed addendum is required');
    if (id !== null) await evidence(tx, scope, id, 'change_request', cr.id);
    return id;
  }
  submit(id: string, body: Submit, key: string) {
    return this.write(id, 'change_request.submit', async (tx, scope, _actor, p, project, cr) => {
      const result = await withIdempotency(
        tx,
        { command: 'change_request.submit', key, body: { changeRequestId: id, ...body } },
        async () => {
          assertVersion(cr, body.expectedVersion);
          assertOpen(project);
          if (cr.status === 'submitted' || cr.pricing === null || cr.scopeImpact === null)
            throw new ConflictException({
              code: 'assessment_required',
              message: 'Change request cannot be routed without an impact assessment',
            });
          if (cr.status !== 'assessing') throw transition('Change request is not being assessed');
          const signedAddendumDocumentId = await this.addendum(tx, scope, cr, body);
          const directory = await this.approvals.loadDirectory(
            tx,
            scope,
            CHANGE_REQUEST_WORKFLOW_SPEC,
          );
          const requesterIsFounder =
            directory.roleMembers.get('founder')?.includes(p.userId) ?? false;
          const {
            number,
            title,
            pricing,
            currency,
            amount,
            nprEquivalent,
            requiresSignedAddendum,
            scopeImpact,
            effortHours,
            timelineImpactDays,
            budgetImpact,
            revisedQuotationId,
            internalCostImpactNpr,
            marginImpactPct,
          } = cr;
          const request = await this.approvals.submit(tx, {
            documentType: CHANGE_REQUEST_DOCUMENT_TYPE,
            documentId: cr.id,
            documentNumber: number,
            title: number + ': ' + title,
            snapshot: {
              changeRequestId: cr.id,
              projectId: project.id,
              projectCode: project.code,
              number,
              title,
              pricing,
              currency,
              amount,
              nprEquivalent,
              requiresSignedAddendum,
              signedAddendumDocumentId,
              scopeImpact,
              effortHours,
              timelineImpactDays,
              budgetImpact,
              revisedQuotationId,
              internalCostImpactNpr,
              marginImpactPct,
            },
            facts: changeRequestApprovalFacts({
              nprEquivalent,
              requesterIsFounder,
              projectId: project.id,
            }),
            requesterUserId: p.userId,
            submittedByUserId: p.userId,
            sodUserIds: [...new Set([p.userId, cr.requestedBy])],
          });
          if (request.status === 'blocked')
            throw invalid('no_eligible_approver', 'No eligible approver for this change request');
          return {
            status: 201,
            response: dto(
              await change(tx, this.audit, cr, 'submitted', {
                status: 'pending_internal_approval',
                approvalRequestId: request.requestId,
                signedAddendumDocumentId,
              }),
            ),
          };
        },
      );
      return crVisibleTo(p, result.response);
    });
  }
  async recordCustomerCrDecision(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: Submit & {
      changeRequestId: string;
      customerPartyId: string;
      decision: 'approve' | 'reject';
      actorUserId: string;
      comment?: string | undefined;
    },
  ) {
    const { project, cr } = await lockCr(tx, scope, input.changeRequestId);
    if (project.customerPartyId !== input.customerPartyId?.toLowerCase()) throw missing();
    assertOpen(project);
    if (cr.status !== 'pending_customer_approval')
      throw transition('Change request is not awaiting customer approval');
    assertVersion(cr, input.expectedVersion);
    const approved = input.decision === 'approve';
    if (!approved && !input.comment?.trim())
      throw invalid('comment_required', 'A rejection requires a comment');
    const status = approved ? 'approved' : 'rejected';
    const signedAddendumDocumentId = approved
      ? await this.addendum(tx, scope, cr, input)
      : cr.signedAddendumDocumentId;
    const updated = await change(
      tx,
      this.audit,
      cr,
      'customer_' + status,
      {
        status,
        customerDecision: status,
        customerDecidedAt: new Date(),
        customerDecidedBy: input.actorUserId,
        signedAddendumDocumentId,
      },
      { comment: input.comment ?? null, ...(approved ? { signedAddendumDocumentId } : {}) },
    );
    const message = notice(updated, 'customer ' + status);
    await this.notify.notifyUser(tx, { ...message, userId: project.projectManagerUserId });
    if (approved) await this.notify.notifyRole(tx, 'finance', message);
    return portalChangeRequest(dto(updated));
  }
  private async revisedBudget(
    tx: DbTransaction,
    scope: TxScope,
    cr: Cr,
  ): Promise<ProjectBudgetDraft | undefined> {
    const impact = cr.internalCostImpactNpr;
    if (impact === null || decimalToHundredths(impact) === 0n) return undefined;
    const current = (await budgetsOfProject(tx, scope, cr.projectId)).find(
      (b) => b.status === 'approved',
    );
    if (!current) return undefined;
    const lines = (await budgetLinesOf(tx, scope, current.id)).map((l) => ({
      category: l.category,
      description: l.description,
      amount: l.nprEquiv,
      nprEquivalent: l.nprEquiv,
    }));
    const delta = new Dec(impact);
    if (delta.isPositive()) {
      lines.push({
        category: 'other',
        description: ('CR ' + cr.number + ': ' + cr.title).slice(0, 500),
        amount: impact,
        nprEquivalent: impact,
      });
    } else {
      let remaining = delta.abs();
      if (remaining.gt(current.totalNprEquiv))
        throw invalid(
          'invalid_budget_revision',
          'Cost reduction exceeds the approved budget total',
        );
      for (let i = lines.length - 1; i >= 0 && remaining.gt(0); i--) {
        const line = lines[i]!;
        const amount = new Dec(line.amount);
        const take = Dec.min(amount, remaining);
        remaining = remaining.minus(take);
        if (amount.eq(take) && i > 0) {
          lines.pop();
        } else {
          line.amount = amount.minus(take).toFixed(2);
          line.nprEquivalent = line.amount;
        }
      }
    }
    const total = new Dec(current.totalNprEquiv).plus(impact).toFixed(2);
    return { currency: 'NPR', lines, total, totalNpr: total };
  }
  async applyChangeRequestInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: Apply & {
      changeRequestId: string;
      actorUserId: string;
      budget?: ProjectBudgetDraft;
    },
  ) {
    const { project, cr } = await lockCr(tx, scope, input.changeRequestId);
    if (cr.status !== 'approved')
      throw transition('Customer approval is required before applying a change request');
    assertVersion(cr, input.expectedVersion);
    assertOpen(project);
    const negative =
      cr.pricing === 'priced' && cr.amount !== null && decimalToHundredths(cr.amount) < 0n;
    if (input.descopeMode !== undefined && !negative)
      throw invalid('invalid_descope_mode', 'Only a priced reduction has a descope mode');
    const label = cr.number + ': ' + cr.title;
    const budget = input.budget ?? (await this.revisedBudget(tx, scope, cr));
    const planRevision = await this.lifecycle.applyApprovedCrPlanAndBudgetRevision(
      tx,
      scope,
      actor,
      {
        projectId: project.id,
        changeRequestId: cr.id,
        reason: 'CR ' + label,
        submittedByUserId: input.actorUserId,
        plannedEndDeltaDays: cr.timelineImpactDays ?? 0,
        budget,
      },
    );
    let salesOrderAmendment = null;
    if (
      cr.pricing === 'priced' &&
      cr.amount !== null &&
      cr.nprEquivalent !== null &&
      project.salesOrderId !== null
    ) {
      const [order] = await tx
        .select({ currency: salesOrders.currency })
        .from(salesOrders)
        .where(scoped(scope).where(salesOrders, eq(salesOrders.id, project.salesOrderId)));
      if (order?.currency !== cr.currency)
        throw invalid('currency_mismatch', 'Change request currency must match the sales order');
      salesOrderAmendment = await this.orders.applyChangeRequestAmendment(tx, scope, actor, {
        salesOrderId: project.salesOrderId,
        changeRequestId: cr.id,
        priceDelta: cr.amount,
        priceDeltaNpr: cr.nprEquivalent,
        label: label.slice(0, 200),
        taxCodeId: input.taxCodeId,
        descopeMode: input.descopeMode,
      });
    }
    const descopeMode = negative
      ? salesOrderAmendment?.mode === 'credit_note_required'
        ? 'credit_note'
        : (input.descopeMode ?? 'reduce_planned_lines')
      : null;
    const updated = await change(
      tx,
      this.audit,
      cr,
      'applied',
      {
        status: 'applied',
        appliedAt: new Date(),
        appliedBy: actor.kind === 'user' ? actor.id : null,
        descopeMode,
      },
      { planRevision, salesOrderAmendment },
    );
    return { changeRequest: dto(updated), planRevision, salesOrderAmendment };
  }
  apply(id: string, body: Apply) {
    return this.write(id, 'change_request.apply', async (tx, scope, actor, p) =>
      crVisibleTo(
        p,
        (
          await this.applyChangeRequestInTx(tx, scope, actor, {
            ...body,
            changeRequestId: id,
            actorUserId: p.userId,
          })
        ).changeRequest,
      ),
    );
  }
  withdraw(id: string, body: { expectedVersion: number; reason: string }) {
    return this.write(id, 'change_request.submit', async (tx, _scope, actor, p, project, cr) => {
      assertOpen(project);
      assertVersion(cr, body.expectedVersion);
      if (
        ![
          'submitted',
          'assessing',
          'pending_internal_approval',
          'pending_customer_approval',
        ].includes(cr.status)
      )
        throw transition('Change request cannot be withdrawn in this status');
      if (cr.status === 'pending_internal_approval' && cr.approvalRequestId)
        await this.approvals.cancel(tx, cr.approvalRequestId, body.reason, actor);
      return crVisibleTo(
        p,
        dto(
          await change(tx, this.audit, cr, 'withdrawn', {
            status: 'withdrawn',
            withdrawnReason: body.reason,
          }),
        ),
      );
    });
  }
  list(projectId: string) {
    const { scope, actor, principal: p } = this.staff();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [project] = await tx
          .select()
          .from(projects)
          .where(scoped(scope).where(projects, eq(projects.id, projectId)));
        if (!project) throw projectNotFound();
        await reach(tx, p, project, 'change_request.read');
        const rows = await tx
          .select()
          .from(requests)
          .where(scoped(scope).where(requests, eq(requests.projectId, projectId)))
          .orderBy(desc(requests.createdAt), requests.id);
        return { items: rows.map((cr) => crVisibleTo(p, dto(cr))) };
      },
      READ_ONLY,
    );
  }
  get(id: string) {
    const { scope, actor, principal: p } = this.staff();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select({ cr: requests, project: projects })
          .from(requests)
          .innerJoin(projects, scoped(scope).where(projects, eq(projects.id, requests.projectId)))
          .where(scoped(scope).where(requests, eq(requests.id, id)));
        if (!row) throw missing();
        await reach(tx, p, row.project, 'change_request.read');
        return crVisibleTo(p, dto(row.cr));
      },
      READ_ONLY,
    );
  }
}
