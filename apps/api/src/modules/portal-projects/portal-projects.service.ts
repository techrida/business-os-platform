// Customer project reads and actions (US-218/219). The authenticated party owns the parent
// before any child lookup. Writes hold its NO KEY UPDATE lock through the domain change and audit.
import * as contracts from '@bos/contracts';
import {
  documents,
  projectChangeRequests as cr,
  projects,
  projectPortalComments,
  projectSharedDocuments,
  scoped,
  uatSessions,
} from '@bos/db';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { z } from 'zod';
import { DB, type Db } from '../../platform/db/db.module';
import { withTx, READ_ONLY, type DbTransaction as Tx, type TxScope } from '../../platform/db/tx';
import { withIdempotency } from '../../platform/db/idempotency';
import { AuditService } from '../../platform/audit/audit.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { ChangeRequestsService } from '../change-requests/change-requests.service';
import { dto } from '../change-requests/change-request-state';
import { portalChangeRequest } from '../change-requests/portal-change-request';
import { UatService, portalUatSession } from '../uat/uat.service';
import { PmMilestonesService } from '../pm/milestones/pm-milestones.service';
import { ProjectSharedDocumentsService } from '../pm/milestones/shared-documents/project-shared-documents.service';
import { checkProjectDocument } from '../pm/milestones/project-document.check';
import { assertProjectEditable } from '../pm/pm-access';
import { ProjectsCaller } from '../projects/projects.caller';
import { withProjectTx, type ProjectRow } from '../projects/project-lock';
import { assertCustomerCaller } from '../portal/portal.caller';
import { summaries, milestones, comments, sharedDocuments } from './portal-projects.customer';

const hidden = () => new NotFoundException('Project resource not found');
const hiddenReferenceCodes = new Set([
  'invalid_document',
  'invalid_evidence_document',
  'invalid_test_case',
  'document_not_clean',
]);

function one<T>(rows: T[]): T {
  if (!rows[0]) throw hidden();
  return rows[0];
}
async function requests(tx: Tx, scope: TxScope, projectId: string, id?: string) {
  return tx
    .select()
    .from(cr)
    .where(
      scoped(scope).where(cr, and(eq(cr.projectId, projectId), id ? eq(cr.id, id) : undefined)),
    )
    .orderBy(cr.createdAt, cr.id);
}
async function sessions(tx: Tx, scope: TxScope, projectId: string, id?: string) {
  return tx
    .select()
    .from(uatSessions)
    .where(
      scoped(scope).where(
        uatSessions,
        and(
          eq(uatSessions.projectId, projectId),
          ne(uatSessions.status, 'draft'),
          id ? eq(uatSessions.id, id) : undefined,
        ),
      ),
    )
    .orderBy(uatSessions.createdAt, uatSessions.id);
}
async function ownFile(tx: Tx, scope: TxScope, projectId: string, id: string, userId: string) {
  one(
    await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.id, id),
            eq(documents.ownerId, projectId),
            eq(documents.ownerType, 'project_shared_document'),
            eq(documents.createdBy, userId),
            isNull(documents.removedAt),
          ),
        ),
      )
      .for('share'),
  );
  if ((await checkProjectDocument(tx, scope, projectId, id)) !== 'ok') throw hidden();
}
type Customer = ReturnType<ProjectsCaller['current']> & { partyId: string };

@Injectable()
export class PortalProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ProjectsCaller,
    private readonly changes: ChangeRequestsService,
    private readonly acceptance: UatService,
    private readonly delivery: PmMilestonesService,
    private readonly files: ProjectSharedDocumentsService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  private customer(): Customer {
    const who = this.caller.current();
    assertCustomerCaller(who.principal);
    return { ...who, partyId: who.principal.partyId! };
  }
  list() {
    const { scope, actor, partyId } = this.customer();
    return withTx(this.db, scope, actor, (tx) => summaries(tx, scope, partyId), READ_ONLY);
  }
  private project<T>(
    id: string,
    write: boolean,
    fn: (tx: Tx, who: Customer, p: ProjectRow) => Promise<T>,
  ) {
    const who = this.customer();
    const operation = async (tx: Tx) => {
      const rows = await tx
        .select()
        .from(projects)
        .where(
          scoped(who.scope).where(
            projects,
            and(eq(projects.id, id), eq(projects.customerPartyId, who.partyId)),
          ),
        )
        .for(write ? 'no key update' : 'share');
      const project = one(rows);
      if (!contracts.portalProjectStatusOf(project.status)) throw hidden();
      if (write) assertProjectEditable(project);
      try {
        return await fn(tx, who, project);
      } catch (error) {
        if (error instanceof NotFoundException) throw hidden();
        if (error instanceof UnprocessableEntityException) {
          const detail = error.getResponse();
          if (
            typeof detail === 'object' &&
            'code' in detail &&
            typeof detail.code === 'string' &&
            hiddenReferenceCodes.has(detail.code)
          )
            throw hidden();
        }
        throw error;
      }
    };
    return write
      ? withProjectTx(this.db, who.scope, who.actor, operation)
      : withTx(this.db, who.scope, who.actor, operation, READ_ONLY);
  }
  get(id: string) {
    return this.project(id, false, async (tx, w, p) =>
      one(await summaries(tx, w.scope, w.partyId, p.id)),
    );
  }
  milestones(id: string) {
    return this.project(id, false, (tx, w, p) => milestones(tx, w.scope, p.id));
  }
  comments(id: string) {
    return this.project(id, false, (tx, w, p) => comments(tx, w.scope, p.id));
  }
  documents(id: string) {
    return this.project(id, false, (tx, w, p) => sharedDocuments(tx, w.scope, p.id));
  }
  async link(id: string, documentId: string) {
    const { scope, partyId } = this.customer();
    // The link service uses the pool itself. Do not hold another connection while it runs.
    const visible = async () => {
      const [row] = await this.db
        .select({ status: projects.status })
        .from(projects)
        .where(
          scoped(scope).where(
            projects,
            and(eq(projects.id, id), eq(projects.customerPartyId, partyId)),
          ),
        );
      if (!row || !contracts.portalProjectStatusOf(row.status)) throw hidden();
    };
    await visible();
    try {
      const link = await this.files.issueCustomerLink(scope, {
        projectId: id,
        documentId,
        customerPartyId: partyId,
      });
      await visible(); // Cancellation or transfer during signing must hide the link.
      return link;
    } catch (error) {
      if (error instanceof NotFoundException) throw hidden();
      throw error;
    }
  }
  requests(id: string) {
    return this.project(id, false, async (tx, w, p) =>
      (await requests(tx, w.scope, p.id)).map((row) => portalChangeRequest(dto(row))),
    );
  }
  request(id: string, crId: string) {
    return this.project(id, false, async (tx, w, p) =>
      portalChangeRequest(dto(one(await requests(tx, w.scope, p.id, crId)))),
    );
  }
  sessions(id: string) {
    return this.project(id, false, async (tx, w, p) =>
      Promise.all((await sessions(tx, w.scope, p.id)).map((s) => portalUatSession(tx, w.scope, s))),
    );
  }
  session(id: string, sessionId: string) {
    return this.project(id, false, async (tx, w, p) =>
      portalUatSession(tx, w.scope, one(await sessions(tx, w.scope, p.id, sessionId))),
    );
  }

  signMilestone(id: string, milestoneId: string, body: contracts.PortalMilestoneSignOffBody) {
    return this.project(id, true, async (tx, w, p) => {
      one(await milestones(tx, w.scope, p.id, milestoneId));
      const [published] = await tx
        .select({ id: projectSharedDocuments.id })
        .from(projectSharedDocuments)
        .where(
          scoped(w.scope).where(
            projectSharedDocuments,
            and(
              eq(projectSharedDocuments.projectId, p.id),
              eq(projectSharedDocuments.documentId, body.signoffDocumentId),
            ),
          ),
        );
      if (published) {
        if ((await checkProjectDocument(tx, w.scope, p.id, body.signoffDocumentId)) !== 'ok')
          throw hidden();
      } else {
        await ownFile(tx, w.scope, p.id, body.signoffDocumentId, w.principal.userId);
      }
      await this.delivery.recordMilestoneCustomerSignoff(tx, w.scope, {
        milestoneId,
        signoffDocumentId: body.signoffDocumentId,
        actorUserId: w.principal.userId,
      });
      return one(await milestones(tx, w.scope, p.id, milestoneId));
    });
  }
  private async inform(
    tx: Tx,
    p: ProjectRow,
    id: string,
    entityType: string,
    action: string,
    title: string,
  ) {
    await this.audit.record(tx, { action, entityId: id, entityType });
    await this.notify.notifyUser(tx, {
      userId: p.projectManagerUserId,
      title,
      body: p.name,
      link: '/projects/' + p.id,
      dedupeKey: action + ':' + id,
    });
  }
  comment(
    id: string,
    body: z.infer<typeof contracts.CreatePortalProjectCommentBodySchema>,
    key: string,
  ) {
    return this.project(
      id,
      true,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.project.comment', key, body: { projectId: p.id, ...body } },
            async () => {
              const row = one(
                await tx
                  .insert(projectPortalComments)
                  .values({
                    ...w.scope,
                    projectId: p.id,
                    authorUserId: w.principal.userId,
                    authorKind: 'customer',
                    body: body.body,
                  })
                  .returning({ id: projectPortalComments.id }),
              );
              await this.inform(
                tx,
                p,
                row.id,
                'project_portal_comments',
                'portal.project.commented',
                'New customer comment',
              );
              return { status: 201, response: one(await comments(tx, w.scope, p.id, row.id)) };
            },
          )
        ).response,
    );
  }
  share(id: string, body: z.infer<typeof contracts.SharePortalDocumentBodySchema>, key: string) {
    return this.project(
      id,
      true,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.project.share', key, body: { projectId: p.id, ...body } },
            async () => {
              await ownFile(tx, w.scope, p.id, body.documentId, w.principal.userId);
              if (body.changeRequestId)
                one(await requests(tx, w.scope, p.id, body.changeRequestId));
              if (body.uatSessionId) one(await sessions(tx, w.scope, p.id, body.uatSessionId));
              const [row] = await tx
                .insert(projectSharedDocuments)
                .values({
                  ...w.scope,
                  projectId: p.id,
                  documentId: body.documentId,
                  kind: body.kind,
                  changeRequestId: body.changeRequestId ?? null,
                  uatSessionId: body.uatSessionId ?? null,
                  sharedBy: 'customer',
                  sharedByUserId: w.principal.userId,
                })
                .onConflictDoNothing({
                  target: [
                    projectSharedDocuments.tenantId,
                    projectSharedDocuments.organizationId,
                    projectSharedDocuments.projectId,
                    projectSharedDocuments.documentId,
                  ],
                })
                .returning({ id: projectSharedDocuments.id });
              if (!row) throw new ConflictException('Document already shared on this project');
              await this.inform(
                tx,
                p,
                row.id,
                'project_shared_documents',
                'portal.document.shared',
                'Customer shared a document',
              );
              return {
                status: 201,
                response: one(await sharedDocuments(tx, w.scope, p.id, row.id)),
              };
            },
          )
        ).response,
    );
  }
  submit(
    id: string,
    body: z.infer<typeof contracts.SubmitPortalChangeRequestBodySchema>,
    key: string,
  ) {
    return this.project(
      id,
      true,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.change_request.submit', key, body: { projectId: p.id, ...body } },
            async () => ({
              status: 201,
              response: await this.changes.submitChangeRequest(tx, w.scope, w.actor, {
                ...body,
                origin: 'portal',
                projectId: p.id,
                customerPartyId: w.partyId,
                requestedByUserId: w.principal.userId,
              }),
            }),
          )
        ).response,
    );
  }
  decide(
    id: string,
    crId: string,
    body: z.infer<typeof contracts.DecidePortalChangeRequestBodySchema>,
  ) {
    return this.project(id, true, async (tx, w, p) => {
      one(await requests(tx, w.scope, p.id, crId));
      return this.changes.recordCustomerCrDecision(tx, w.scope, w.actor, {
        ...body,
        changeRequestId: crId,
        actorUserId: w.principal.userId,
        customerPartyId: w.partyId,
      });
    });
  }
  observe(id: string, sessionId: string, body: contracts.UatObservationInput, key: string) {
    return this.project(id, true, async (tx, w, p) => {
      one(await sessions(tx, w.scope, p.id, sessionId));
      return (
        await withIdempotency(
          tx,
          { command: 'portal.uat.observe', key, body: { projectId: p.id, sessionId, ...body } },
          async () => ({
            status: 201,
            response: contracts.PortalUatSessionSchema.shape.observations.element.parse(
              await this.acceptance.addUatObservation(tx, w.scope, w.actor, {
                ...body,
                sessionId,
                customerPartyId: w.partyId,
              }),
            ),
          }),
        )
      ).response;
    });
  }
  signUat(
    id: string,
    sessionId: string,
    body: z.infer<typeof contracts.PortalUatSignOffBodySchema>,
  ) {
    return this.project(id, true, async (tx, w, p) => {
      one(await sessions(tx, w.scope, p.id, sessionId));
      return this.acceptance.recordCustomerUatDecision(tx, w.scope, w.actor, {
        ...body,
        sessionId,
        customerPartyId: w.partyId,
      });
    });
  }
}
