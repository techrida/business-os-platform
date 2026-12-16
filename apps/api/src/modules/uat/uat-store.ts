import type { Permission, UatObservationDto, UatSessionDto } from '@bos/contracts';
import {
  documents,
  documentVersions,
  projects,
  scoped,
  uatObservations,
  uatSessions,
  uatTestCases,
  uatWaivers,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction as Tx, TxScope } from '../../platform/db/tx';
import { assertProjectReach } from '../pm/pm-access';
import { lockProject, projectNotFound, type ProjectRow } from '../projects/project-lock';

const currentVersion = alias(documentVersions, 'current_version');

export type Session = typeof uatSessions.$inferSelect;
export const conflict = (code: string, message: string) => new ConflictException({ code, message });
export const invalid = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
export const missing = () =>
  new NotFoundException({ code: 'not_found', message: 'UAT record not found' });
export function checkVersion(version: number, expected: number) {
  if (version !== expected)
    throw new ConflictException('This record was changed by someone else; reload it and try again');
}
export function editable(project: ProjectRow) {
  if (project.status === 'completed' || project.status === 'cancelled')
    throw conflict('invalid_transition', 'The project is closed');
}
export async function access(
  tx: Tx,
  scope: TxScope,
  p: Principal,
  project: ProjectRow,
  action: Permission,
) {
  if (p.orgKind !== 'staff')
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  await assertProjectReach(tx, scope, p, 'uat.read', project, { onDeny: 'not_found' });
  if (action === 'uat.read') return;
  const decision = can(p, action, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    ownerUserId: project.projectManagerUserId,
  });
  if (!decision.allowed)
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: decision.reason,
    });
}
export async function readProject(tx: Tx, scope: TxScope, id: string) {
  const [project] = await tx
    .select()
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, id)));
  if (!project) throw projectNotFound();
  return project;
}
export async function loadSession(tx: Tx, scope: TxScope, id: string, lock: boolean) {
  const query = () =>
    tx
      .select()
      .from(uatSessions)
      .where(scoped(scope).where(uatSessions, eq(uatSessions.id, id)));
  const [head] = await query();
  if (!head) throw missing();
  if (!lock) return { session: head, project: await readProject(tx, scope, head.projectId) };
  const project = await lockProject(tx, scope, head.projectId);
  const [session] = await query().for('no key update');
  if (!session) throw missing();
  return { project, session };
}
export async function observationDtos(
  tx: Tx,
  scope: TxScope,
  sessionId: string,
  id?: string,
): Promise<UatObservationDto[]> {
  const rows = await tx
    .select({ obs: uatObservations, requestId: uatWaivers.approvalRequestId })
    .from(uatObservations)
    .leftJoin(
      uatWaivers,
      scoped(scope).where(uatWaivers, eq(uatWaivers.id, uatObservations.waiverId)),
    )
    .where(
      scoped(scope).where(
        uatObservations,
        and(
          eq(uatObservations.uatSessionId, sessionId),
          id ? eq(uatObservations.id, id) : undefined,
        ),
      ),
    )
    .orderBy(uatObservations.createdAt, uatObservations.id);
  return rows.map(({ obs, requestId }) => ({
    id: obs.id,
    testCaseId: obs.testCaseId,
    severity: obs.severity,
    status: obs.status,
    description: obs.description,
    documentIds: obs.documentIds,
    waiverApprovalRequestId: requestId,
    createdAt: obs.createdAt.toISOString(),
  }));
}
export async function dto(tx: Tx, scope: TxScope, s: Session): Promise<UatSessionDto> {
  const testCases = await tx
    .select({
      id: uatTestCases.id,
      title: uatTestCases.title,
      steps: uatTestCases.steps,
      expectedResult: uatTestCases.expectedResult,
      result: uatTestCases.result,
    })
    .from(uatTestCases)
    .where(scoped(scope).where(uatTestCases, eq(uatTestCases.uatSessionId, s.id)))
    .orderBy(uatTestCases.seq);
  return {
    id: s.id,
    projectId: s.projectId,
    milestoneId: s.milestoneId,
    title: s.title,
    status: s.status,
    testCases,
    observations: await observationDtos(tx, scope, s.id),
    sentAt: s.sentAt?.toISOString() ?? null,
    signedOffAt: s.signedOffAt?.toISOString() ?? null,
    signedOffByUserId: s.signedOffBy,
    documentIds: s.documentIds,
    version: s.version,
  };
}
export function acceptedSessions(tx: Tx, scope: TxScope, projectId: string) {
  return tx
    .select()
    .from(uatSessions)
    .where(
      scoped(scope).where(
        uatSessions,
        and(
          eq(uatSessions.projectId, projectId),
          inArray(uatSessions.status, ['accepted', 'accepted_with_observations']),
        ),
      ),
    )
    .orderBy(uatSessions.createdAt, uatSessions.id);
}
export async function hasCritical(tx: Tx, scope: TxScope, projectId: string) {
  const rows = await tx
    .select({ id: uatObservations.id })
    .from(uatObservations)
    .innerJoin(
      uatSessions,
      scoped(scope).where(uatSessions, eq(uatSessions.id, uatObservations.uatSessionId)),
    )
    .where(
      scoped(scope).where(
        uatObservations,
        and(
          eq(uatSessions.projectId, projectId),
          eq(uatObservations.status, 'open'),
          eq(uatObservations.severity, 'critical'),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
export async function evidence(
  tx: Tx,
  scope: TxScope,
  projectId: string,
  sessionId: string | null,
  ids: readonly string[],
  purpose: 'attachment' | 'sign_off' = 'attachment',
) {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
  if (!unique.length) return;
  if (purpose === 'sign_off' && !sessionId) throw missing();
  const docs = await tx
    .selectDistinctOn([documents.id], {
      id: documents.id,
      removedAt: documents.removedAt,
      currentVersionId: documents.currentVersionId,
      currentFilename: currentVersion.filename,
      versionId: documentVersions.id,
      filename: documentVersions.filename,
      status: documentVersions.status,
    })
    .from(documents)
    .leftJoin(
      documentVersions,
      and(
        eq(documentVersions.documentId, documents.id),
        eq(documentVersions.tenantId, documents.tenantId),
        eq(documentVersions.organizationId, documents.organizationId),
      ),
    )
    .leftJoin(
      currentVersion,
      and(
        eq(currentVersion.id, documents.currentVersionId),
        eq(currentVersion.tenantId, documents.tenantId),
        eq(currentVersion.organizationId, documents.organizationId),
      ),
    )
    .where(
      scoped(scope).where(
        documents,
        and(
          inArray(documents.id, unique),
          or(
            purpose === 'attachment'
              ? and(
                  eq(documents.ownerType, 'project_shared_document'),
                  eq(documents.ownerId, projectId),
                )
              : undefined,
            sessionId
              ? and(eq(documents.ownerType, 'uat_package'), eq(documents.ownerId, sessionId))
              : undefined,
          ),
        ),
      ),
    )
    .orderBy(documents.id, desc(documentVersions.version));
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const id of unique) {
    const doc = byId.get(id);
    if (!doc || doc.removedAt || doc.status !== 'clean' || doc.versionId !== doc.currentVersionId)
      throw invalid(
        'invalid_evidence_document',
        `Evidence file ${doc?.currentFilename ?? doc?.filename ?? id} is unavailable or its newest version has not passed the file check.`,
      );
  }
}
