import { PortalUatSessionSchema } from '@bos/contracts';
import type {
  CreateUatSessionBody,
  PortalUatSession,
  RequestUatWaiverBody,
  UatObservationInput,
  UatSignOffBody,
} from '@bos/contracts';
import {
  documents,
  documentVersions,
  users,
  idpOrgs,
  scoped,
  projectMilestones,
  uatSessions,
  uatTestCases,
  uatObservations,
} from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DB, type Db, type DbTransaction as Tx } from '../../platform/db/db.module';
import { type TxScope, type Actor, READ_ONLY, withTx } from '../../platform/db/tx';
import { UNSCANNED_ENGINE } from '../../platform/documents/finish-unscanned';
import { GENERATED_ENGINE } from '../../platform/documents/mark-version-clean';
import { NotifyService } from '../../platform/notify/notify.service';
import { ApprovalsService } from '../approvals/requests.service';
import { ProjectsCaller } from '../projects/projects.caller';
import { lockProject, withProjectTx } from '../projects/project-lock';
import { ProjectsLifecycleService } from '../projects/projects-lifecycle.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import {
  access,
  acceptedSessions,
  checkVersion,
  conflict,
  dto,
  editable,
  evidence,
  hasCritical,
  invalid,
  loadSession,
  missing,
  observationDtos,
  readProject,
  type Session,
} from './uat-store';
import { plannedUatLines, signOffEvidenceRequired, triggerUatBilling } from './uat-billing';
import { submitWaiver } from './uat-waiver';

interface CustomerSession {
  sessionId: string;
  /** The portal resolves this party from the authenticated customer. */
  customerPartyId: string;
}

async function sentSession(tx: Tx, scope: TxScope, input: CustomerSession) {
  const head = await loadSession(tx, scope, input.sessionId, true);
  if (head.project.customerPartyId !== input.customerPartyId.toLowerCase()) throw missing();
  editable(head.project);
  if (head.session.status !== 'sent_to_customer')
    throw conflict('invalid_transition', 'The session is not awaiting a decision');
  return head;
}

function portalObservation({
  id,
  description,
  severity,
  status,
}: PortalUatSession['observations'][number]) {
  return { id, description, severity, status };
}

async function insertObservation(
  tx: Tx,
  scope: TxScope,
  s: Session,
  userId: string,
  body: UatObservationInput,
) {
  if (body.testCaseId) {
    const [testCase] = await tx
      .select({ id: uatTestCases.id })
      .from(uatTestCases)
      .where(
        scoped(scope).where(
          uatTestCases,
          and(eq(uatTestCases.id, body.testCaseId), eq(uatTestCases.uatSessionId, s.id)),
        ),
      );
    if (!testCase)
      throw invalid(
        'invalid_test_case',
        'The test case belongs to another session or does not exist',
      );
  }
  await evidence(tx, scope, s.projectId, s.id, body.documentIds);
  const [row] = await tx
    .insert(uatObservations)
    .values({
      ...scope,
      uatSessionId: s.id,
      testCaseId: body.testCaseId ?? null,
      description: body.description,
      severity: body.severity,
      raisedBy: userId,
      documentIds: body.documentIds,
    })
    .returning();
  if (!row) throw new Error('Missing inserted observation');
  return row;
}

@Injectable()
export class UatService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ProjectsCaller,
    private readonly lifecycle: ProjectsLifecycleService,
    private readonly sales: SalesOrdersService,
    private readonly approvals: ApprovalsService,
    @Optional() private readonly notify?: NotifyService,
  ) {}

  list(projectId: string) {
    const { scope, principal, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await access(tx, scope, principal, await readProject(tx, scope, projectId), 'uat.read');
        const sessions = await tx
          .select()
          .from(uatSessions)
          .where(scoped(scope).where(uatSessions, eq(uatSessions.projectId, projectId)))
          .orderBy(uatSessions.createdAt, uatSessions.id);
        return { items: await Promise.all(sessions.map((s) => dto(tx, scope, s))) };
      },
      READ_ONLY,
    );
  }
  get(id: string) {
    const { scope, principal, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { project, session } = await loadSession(tx, scope, id, false);
        await access(tx, scope, principal, project, 'uat.read');
        return dto(tx, scope, session);
      },
      READ_ONLY,
    );
  }
  create(body: CreateUatSessionBody) {
    const { scope, principal, actor } = this.caller.current();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, body.projectId);
      await access(tx, scope, principal, project, 'uat.write');
      editable(project);
      if (body.milestoneId) {
        const [m] = await tx
          .select({ id: projectMilestones.id })
          .from(projectMilestones)
          .where(
            scoped(scope).where(
              projectMilestones,
              and(
                eq(projectMilestones.id, body.milestoneId),
                eq(projectMilestones.projectId, project.id),
              ),
            ),
          );
        if (!m) throw invalid('invalid_milestone', 'The milestone must belong to the project');
      }
      await evidence(tx, scope, project.id, null, body.documentIds);
      const [s] = await tx
        .insert(uatSessions)
        .values({
          ...scope,
          projectId: project.id,
          milestoneId: body.milestoneId ?? null,
          title: body.title,
          documentIds: body.documentIds,
        })
        .returning();
      if (!s) throw new Error('Missing inserted session');
      await tx.insert(uatTestCases).values(
        body.testCases.map((t, i) => ({
          ...scope,
          uatSessionId: s.id,
          seq: i + 1,
          title: t.title,
          steps: t.steps ?? null,
          expectedResult: t.expectedResult ?? null,
        })),
      );
      return dto(tx, scope, s);
    });
  }
  send(id: string, expectedVersion: number) {
    const { scope, principal, actor } = this.caller.current();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project, session } = await loadSession(tx, scope, id, true);
      await access(tx, scope, principal, project, 'uat.submit');
      checkVersion(session.version, expectedVersion);
      if (session.status !== 'draft')
        throw conflict('invalid_transition', 'Only a draft can be sent');
      if (project.status !== 'uat')
        await this.lifecycle.transitionToUat(tx, scope, actor, { projectId: project.id });
      await evidence(tx, scope, project.id, id, session.documentIds);
      const now = new Date();
      const [s] = await tx
        .update(uatSessions)
        .set({
          status: 'sent_to_customer',
          sentBy: actor.id,
          sentAt: now,
          updatedAt: now,
          version: session.version + 1,
        })
        .where(scoped(scope).where(uatSessions, eq(uatSessions.id, id)))
        .returning();
      if (!s) throw missing();
      const customerPartyId = project.customerPartyId;
      const recipients = !customerPartyId
        ? []
        : await tx
            .select({ userId: users.id })
            .from(users)
            .innerJoin(idpOrgs, eq(idpOrgs.id, users.idpOrgId))
            .where(
              and(
                eq(users.tenantId, scope.tenantId),
                eq(idpOrgs.tenantId, scope.tenantId),
                eq(users.status, 'active'),
                eq(idpOrgs.kind, 'customer'),
                eq(idpOrgs.partyId, customerPartyId),
              ),
            );
      for (const { userId } of recipients) {
        await this.notify?.notifyUser(tx, {
          userId,
          title: `${project.code}: UAT ready for review`,
          body: `Acceptance testing package "${s.title}" is ready for your review.`,
          link: `/projects/${project.id}`,
          dedupeKey: `uat.sent:${s.id}:${userId}`,
        });
      }
      return dto(tx, scope, s);
    });
  }
  requestWaiver(id: string, body: RequestUatWaiverBody) {
    const { scope, principal, actor } = this.caller.current();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project, session } = await loadSession(tx, scope, id, true);
      await access(tx, scope, principal, project, 'uat.waiver.request');
      return submitWaiver(this.approvals, tx, scope, project, session, actor.id, body);
    });
  }

  /** Run inside the authenticated customer's project transaction. */
  async recordCustomerUatDecision(
    tx: Tx,
    scope: TxScope,
    actor: Actor,
    input: CustomerSession & UatSignOffBody,
  ): Promise<PortalUatSession> {
    const { project, session } = await sentSession(tx, scope, input);
    checkVersion(session.version, input.expectedVersion);
    if (
      input.decision === 'accept' &&
      (await observationDtos(tx, scope, session.id)).some((o) => o.status === 'open')
    )
      throw invalid(
        'open_observations',
        'Resolve outstanding observations or accept with observations',
      );
    // Accepting with observations and rejecting both rest on at least one observation: one in this body, or one
    // the customer logged on the session before deciding.
    if (
      input.decision !== 'accept' &&
      !input.observations.length &&
      !(await observationDtos(tx, scope, session.id)).length
    )
      throw invalid(
        'missing_observations',
        input.decision === 'reject'
          ? 'Add an observation before rejecting'
          : 'Add an observation before accepting with observations',
      );
    for (const o of input.observations) await insertObservation(tx, scope, session, actor.id, o);
    if (input.signedDocumentId)
      await evidence(tx, scope, project.id, session.id, [input.signedDocumentId], 'sign_off');
    else if (
      input.decision !== 'reject' &&
      (await plannedUatLines(tx, scope, project, session)).length
    )
      throw signOffEvidenceRequired();
    const now = new Date();
    const status = {
      accept: 'accepted',
      accept_with_observations: 'accepted_with_observations',
      reject: 'rejected',
    } as const;
    const [s] = await tx
      .update(uatSessions)
      .set({
        status: status[input.decision],
        signedDocumentId: input.signedDocumentId ?? null,
        signedOffBy: actor.id,
        signedOffAt: sql`clock_timestamp()`,
        signOffComment: input.comment ?? null,
        updatedAt: now,
        version: session.version + 1,
      })
      .where(scoped(scope).where(uatSessions, eq(uatSessions.id, session.id)))
      .returning();
    if (!s) throw missing();
    if (input.decision === 'reject') {
      if (project.status === 'uat')
        await this.lifecycle.revertFromUatToActive(tx, scope, actor, {
          projectId: project.id,
          reason: input.comment?.trim() || 'Customer rejected UAT',
        });
    } else if (!(await hasCritical(tx, scope, project.id))) {
      await triggerUatBilling(this.sales, tx, scope, actor, project, s);
    }
    return portalUatSession(tx, scope, s);
  }
  async addUatObservation(
    tx: Tx,
    scope: TxScope,
    actor: Actor,
    input: CustomerSession & UatObservationInput,
  ) {
    const { session } = await sentSession(tx, scope, input);
    const row = await insertObservation(tx, scope, session, actor.id, input);
    await tx
      .update(uatSessions)
      .set({ version: session.version + 1, updatedAt: new Date() })
      .where(scoped(scope).where(uatSessions, eq(uatSessions.id, session.id)));
    return portalObservation(row);
  }
  resolveObservation(
    id: string,
    observationId: string,
    status: 'fixed' | 'closed',
    expectedVersion: number,
  ) {
    const { scope, principal, actor } = this.caller.current();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project, session } = await loadSession(tx, scope, id, true);
      await access(tx, scope, principal, project, 'uat.write');
      editable(project);
      checkVersion(session.version, expectedVersion);
      const predicate = scoped(scope).where(
        uatObservations,
        and(eq(uatObservations.id, observationId), eq(uatObservations.uatSessionId, id)),
      );
      const [o] = await tx.select().from(uatObservations).where(predicate);
      if (!o) throw missing();
      if (o.status !== 'open' && !(o.status === 'fixed' && status === 'closed'))
        throw conflict('invalid_transition', 'The observation is already resolved');
      await tx
        .update(uatObservations)
        .set({ status, version: o.version + 1, updatedAt: new Date() })
        .where(predicate);
      const [s] = await tx
        .update(uatSessions)
        .set({ version: sql`${uatSessions.version}+1`, updatedAt: new Date() })
        .where(scoped(scope).where(uatSessions, eq(uatSessions.id, id)))
        .returning();
      if (!s) throw missing();
      if (
        o.status === 'open' &&
        o.severity === 'critical' &&
        !(await hasCritical(tx, scope, project.id))
      ) {
        for (const accepted of await acceptedSessions(tx, scope, project.id))
          await triggerUatBilling(this.sales, tx, scope, actor, project, accepted, {});
      }
      return dto(tx, scope, s);
    });
  }
}

/**
 * The package files a customer may open: the session's own `document_ids` (the PM picks them when creating the
 * package), each still live and owned by the session's project or by the session itself, whose newest version (by
 * number, whatever its status) is clean. That is the rule DocumentsService.issueLinkForOwner serves by, so every file
 * listed here opens, and an infected, quarantined or removed one is neither listed nor served. In document_ids order.
 */
export async function uatPackageFiles(
  tx: Tx,
  scope: TxScope,
  s: Pick<Session, 'id' | 'projectId' | 'documentIds'>,
) {
  if (!s.documentIds.length) return [];
  const rows = await tx
    .select({
      documentId: documents.id,
      ownerType: documents.ownerType,
      ownerId: documents.ownerId,
      fileName: documentVersions.filename,
      scanEngine: documentVersions.scanEngine,
    })
    .from(documents)
    .innerJoin(
      documentVersions,
      and(
        eq(
          documentVersions.id,
          tx
            .select({ id: documentVersions.id })
            .from(documentVersions)
            .where(
              and(
                eq(documentVersions.tenantId, documents.tenantId),
                eq(documentVersions.documentId, documents.id),
              ),
            )
            .orderBy(desc(documentVersions.version))
            .limit(1),
        ),
        eq(documentVersions.status, 'clean'),
      ),
    )
    .where(
      scoped(scope).where(
        documents,
        and(
          inArray(documents.id, s.documentIds),
          isNull(documents.removedAt),
          or(
            and(
              eq(documents.ownerType, 'project_shared_document'),
              eq(documents.ownerId, s.projectId),
            ),
            and(eq(documents.ownerType, 'uat_package'), eq(documents.ownerId, s.id)),
          ),
        ),
      ),
    );
  return s.documentIds.flatMap((id) => rows.filter((r) => r.documentId === id));
}

/** The strict customer view shared by reads and sign-off. */
export async function portalUatSession(
  tx: Tx,
  scope: TxScope,
  s: Session,
): Promise<PortalUatSession> {
  const sessionDto = await dto(tx, scope, s);
  const [milestone] = s.milestoneId
    ? await tx
        .select({ title: projectMilestones.title })
        .from(projectMilestones)
        .where(
          scoped(scope).where(
            projectMilestones,
            and(
              eq(projectMilestones.id, s.milestoneId),
              eq(projectMilestones.customerVisible, true),
            ),
          ),
        )
    : [];
  return PortalUatSessionSchema.parse({
    version: s.version,
    id: s.id,
    title: s.title,
    status: s.status,
    milestoneTitle: milestone?.title ?? null,
    testCases: sessionDto.testCases.map(({ id, title, steps, expectedResult }) => ({
      id,
      title,
      steps,
      expectedResult,
    })),
    observations: sessionDto.observations.map(portalObservation),
    documents: (await uatPackageFiles(tx, scope, s)).map(
      ({ documentId, fileName, scanEngine }) => ({
        documentId,
        fileName,
        scanned:
          scanEngine !== null && scanEngine !== UNSCANNED_ENGINE && scanEngine !== GENERATED_ENGINE,
      }),
    ),
    sentAt: sessionDto.sentAt,
  });
}
