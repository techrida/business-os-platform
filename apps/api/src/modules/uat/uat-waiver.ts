import { UatWaiverApprovalFactsSchema, type RequestUatWaiverBody } from '@bos/contracts';
import {
  scoped,
  uatObservations as obs,
  uatWaivers as waivers,
  uatWaiverObservations as members,
} from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';
import type { DbTransaction as Tx, TxScope } from '../../platform/db/tx';
import {
  UAT_WAIVER_DOCUMENT_TYPE,
  UAT_WAIVER_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import type { ApprovalsService } from '../approvals/requests.service';
import type { ProjectRow } from '../projects/project-lock';
import { checkVersion, conflict, editable, invalid, type Session } from './uat-store';
import { waiverAmount } from './uat-billing';

export async function submitWaiver(
  approvals: ApprovalsService,
  tx: Tx,
  scope: TxScope,
  project: ProjectRow,
  session: Session,
  userId: string,
  body: RequestUatWaiverBody,
) {
  editable(project);
  checkVersion(session.version, body.expectedVersion);
  const { observationIds, reason } = body;
  const selected = await tx
    .select({ id: obs.id })
    .from(obs)
    .where(
      scoped(scope).where(
        obs,
        and(
          eq(obs.uatSessionId, session.id),
          inArray(obs.id, observationIds),
          eq(obs.severity, 'critical'),
          eq(obs.status, 'open'),
        ),
      ),
    )
    .orderBy(obs.id)
    .for('no key update');
  if (selected.length !== observationIds.length)
    throw invalid(
      'invalid_waiver_observation',
      'Each observation must be open, critical and on this session',
    );
  const pending = await tx
    .select({ id: members.id })
    .from(members)
    .innerJoin(waivers, scoped(scope).where(waivers, eq(waivers.id, members.waiverId)))
    .where(
      scoped(scope).where(
        members,
        and(inArray(members.observationId, observationIds), eq(waivers.status, 'pending')),
      ),
    )
    .limit(1);
  if (pending.length)
    throw conflict('waiver_already_pending', 'An observation already has a pending waiver');
  // The waiver facts use billing unblocked by approval (0224 and the access catalogue),
  // superseding the D-P5-12 plan to always use total contract_value_npr.
  const amountNpr = await waiverAmount(tx, scope, project, session);
  const criticalCount = observationIds.length;
  const [waiver] = await tx
    .insert(waivers)
    .values({
      ...scope,
      projectId: project.id,
      uatSessionId: session.id,
      requestedBy: userId,
      amountNpr,
      criticalCount,
      reason,
      status: 'pending',
      approvalRequestId: null,
    })
    .returning();
  if (!waiver) throw new Error('Waiver insert returned no row');
  await tx.insert(members).values(
    observationIds.map((observationId) => ({
      ...scope,
      uatSessionId: session.id,
      waiverId: waiver.id,
      observationId,
    })),
  );
  const directory = await approvals.loadDirectory(tx, scope, UAT_WAIVER_WORKFLOW_SPEC);
  const facts = UatWaiverApprovalFactsSchema.parse({
    amountNpr,
    requesterIsFounder: directory.roleMembers.get('founder')?.includes(userId) ?? false,
    projectId: project.id,
    uatSessionId: session.id,
    criticalCount,
  });
  const request = await approvals.submit(tx, {
    documentType: UAT_WAIVER_DOCUMENT_TYPE,
    documentId: waiver.id,
    documentNumber: `UAT-WVR-${waiver.id.slice(0, 8)}`,
    title: `UAT Waiver: ${project.code} - ${session.title}`,
    snapshot: {
      waiverId: waiver.id,
      projectId: project.id,
      projectCode: project.code,
      uatSessionId: session.id,
      observationIds,
      reason,
      amountNpr,
      criticalCount,
    },
    facts,
    requesterUserId: userId,
    sodUserIds: [userId],
  });
  if (request.status === 'blocked')
    throw invalid('no_eligible_approver', 'No eligible approver for this waiver');
  await tx
    .update(waivers)
    .set({
      approvalRequestId: request.requestId,
      version: waiver.version + 1,
      updatedAt: new Date(),
    })
    .where(scoped(scope).where(waivers, eq(waivers.id, waiver.id)));
  return {
    waiverId: waiver.id,
    approvalRequestId: request.requestId,
    status: 'pending' as const,
    amountNpr,
    criticalCount,
  };
}
