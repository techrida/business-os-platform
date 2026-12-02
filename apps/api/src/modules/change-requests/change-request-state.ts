import type { ChangeRequestDto } from '@bos/contracts';
import { projectChangeRequests as requests, scoped } from '@bos/db';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { lockProject, type ProjectRow } from '../projects/project-lock';

export type Cr = typeof requests.$inferSelect;
export const missing = () =>
  new NotFoundException({ code: 'not_found', message: 'Change request not found' });
export const invalid = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
export const transition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });

export function assertOpen(project: ProjectRow) {
  if (project.status === 'completed' || project.status === 'cancelled')
    throw transition('Project is closed');
}
export function assertVersion(cr: Cr, expected: number) {
  if (cr.version !== expected)
    throw new ConflictException('This record was changed by someone else; reload it and try again');
}

export async function lockCr(tx: DbTransaction, scope: TxScope, id: string) {
  const where = scoped(scope).where(requests, eq(requests.id, id));
  const [head] = await tx.select({ projectId: requests.projectId }).from(requests).where(where);
  if (!head) throw missing();
  const project = await lockProject(tx, scope, head.projectId);
  const [cr] = await tx.select().from(requests).where(where).for('no key update');
  if (!cr || cr.projectId !== project.id) throw missing();
  return { cr, project };
}

export function dto(cr: Cr): ChangeRequestDto {
  const {
    id,
    projectId,
    number,
    origin,
    title,
    description,
    reason,
    status,
    pricing,
    currency,
    amount,
    nprEquivalent,
    requiresSignedAddendum,
    signedAddendumDocumentId,
    revisedQuotationId,
    scopeImpact,
    effortHours,
    timelineImpactDays,
    budgetImpact,
    internalCostImpactNpr,
    marginImpactPct,
    approvalRequestId,
    customerDecision,
    documentIds,
    version,
  } = cr;
  return {
    id,
    projectId,
    number,
    origin,
    title,
    description,
    reason,
    status,
    pricing,
    currency,
    amount,
    nprEquivalent,
    requiresSignedAddendum,
    signedAddendumDocumentId,
    revisedQuotationId,
    scopeImpact,
    effortHours,
    timelineImpactDays,
    budgetImpact,
    internalCostImpactNpr,
    marginImpactPct,
    approvalRequestId,
    customerDecision,
    documentIds,
    version,
    requestedByUserId: cr.requestedBy,
    customerDecidedAt: cr.customerDecidedAt?.toISOString() ?? null,
    createdAt: cr.createdAt.toISOString(),
  };
}

export function withoutCost<
  T extends Pick<ChangeRequestDto, 'internalCostImpactNpr' | 'marginImpactPct'>,
>(row: T) {
  const { internalCostImpactNpr: _cost, marginImpactPct: _margin, ...visible } = row;
  return visible;
}

export function auditSnapshot(cr: Cr) {
  return withoutCost(cr);
}

export async function change(
  tx: DbTransaction,
  audit: AuditService,
  cr: Cr,
  action: string,
  fields: Partial<typeof requests.$inferInsert>,
  meta: Record<string, unknown> = {},
) {
  const [updated] = await tx
    .update(requests)
    .set({ ...fields, version: cr.version + 1, updatedAt: new Date() })
    .where(scoped(cr).where(requests, eq(requests.id, cr.id)))
    .returning();
  if (!updated) throw missing();
  await audit.record(tx, {
    entityType: 'project_change_requests',
    entityId: cr.id,
    action: 'change_request.' + action,
    before: auditSnapshot(cr),
    after: auditSnapshot(updated),
    meta,
  });
  return updated;
}

export function notice(cr: Cr, title: string) {
  return {
    title: cr.number + ' ' + title,
    body: cr.title,
    link: '/projects/' + cr.projectId + '/change-requests',
    dedupeKey: 'change_request:' + cr.id + ':' + cr.version,
  };
}
