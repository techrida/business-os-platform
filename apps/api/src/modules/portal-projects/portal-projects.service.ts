import type { Readable } from 'node:stream';
import { DocumentsService, toVersionDto } from '../../platform/documents/documents.service';
// Customer project reads and actions (US-218/219). The authenticated party owns the parent
// before any child lookup. Writes hold its NO KEY UPDATE lock through the domain change and audit.
import * as contracts from '@bos/contracts';
import {
  documents,
  documentVersions,
  idpOrgs,
  users,
  projectChangeRequests as cr,
  projects,
  projectPortalComments,
  projectSharedDocuments,
  scoped,
  uatSessions,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, arrayContains, desc, eq, inArray, isNull, ne, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../../platform/db/db.module';
import { withTx, READ_ONLY, type DbTransaction as Tx, type TxScope } from '../../platform/db/tx';
import { withIdempotency } from '../../platform/db/idempotency';
import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { NotifyService } from '../../platform/notify/notify.service';
import { ChangeRequestsService } from '../change-requests/change-requests.service';
import { dto } from '../change-requests/change-request-state';
import { portalChangeRequest } from '../change-requests/portal-change-request';
import { UatService, portalUatSession, uatPackageFiles } from '../uat/uat.service';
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

type ProjectAction<T> = (tx: Tx, who: Customer, p: ProjectRow) => Promise<T>;

/** Live documents a user of the caller's customer party created. */
function customerDocuments(tx: Tx, who: Customer, condition: SQL) {
  return tx
    .select({ id: documents.id, ownerType: documents.ownerType, ownerId: documents.ownerId })
    .from(documents)
    .innerJoin(
      users,
      and(eq(users.id, documents.createdBy), eq(users.tenantId, documents.tenantId)),
    )
    .innerJoin(idpOrgs, and(eq(idpOrgs.id, users.idpOrgId), eq(idpOrgs.tenantId, users.tenantId)))
    .where(
      scoped(who.scope).where(
        documents,
        and(
          condition,
          isNull(documents.removedAt),
          eq(idpOrgs.kind, 'customer'),
          eq(idpOrgs.partyId, who.partyId),
        ),
      ),
    );
}

async function customerEvidence(tx: Tx, who: Customer, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id).map((id) => id.toLowerCase()))];
  if (!wanted.length) return;
  const found = await customerDocuments(tx, who, inArray(documents.id, wanted));
  if (found.length !== wanted.length) throw hidden();
}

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
    private readonly uploads: DocumentsService,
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
  private projectQuery(tx: Tx, who: Customer, id: string) {
    return tx
      .select()
      .from(projects)
      .where(
        scoped(who.scope).where(
          projects,
          and(eq(projects.id, id), eq(projects.customerPartyId, who.partyId)),
        ),
      );
  }
  private readProject<T>(id: string, fn: ProjectAction<T>) {
    const who = this.customer();
    return withTx(
      this.db,
      who.scope,
      who.actor,
      async (tx) => {
        const project = one(await this.projectQuery(tx, who, id));
        if (!contracts.portalProjectStatusOf(project.status)) throw hidden();
        return fn(tx, who, project);
      },
      READ_ONLY,
    );
  }
  private writeProject<T>(id: string, fn: ProjectAction<T>) {
    const who = this.customer();
    return withProjectTx(this.db, who.scope, who.actor, async (tx) => {
      const project = one(await this.projectQuery(tx, who, id).for('no key update'));
      if (!contracts.portalProjectStatusOf(project.status)) throw hidden();
      try {
        return await fn(tx, who, project);
      } catch (error) {
        if (error instanceof NotFoundException) throw hidden();
        if (error instanceof UnprocessableEntityException) {
          const detail = error.getResponse();
          if (
            typeof detail === 'object' &&
            'details' in detail &&
            detail.details &&
            typeof detail.details === 'object' &&
            'rule' in detail.details &&
            ['sign_off_document_not_clean', 'sign_off_document_not_in_project'].includes(
              String(detail.details.rule),
            )
          )
            throw hidden();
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
    });
  }
  get(id: string) {
    return this.readProject(id, async (tx, w, p) =>
      one(await summaries(tx, w.scope, w.partyId, p.id)),
    );
  }
  milestones(id: string) {
    return this.readProject(id, (tx, w, p) => milestones(tx, w.scope, p.id));
  }
  comments(id: string) {
    return this.readProject(id, (tx, w, p) => comments(tx, w.scope, p.id));
  }
  documents(id: string) {
    return this.readProject(id, (tx, w, p) => sharedDocuments(tx, w.scope, p.id));
  }
  private async checkUploadOwner(
    tx: Tx,
    w: Customer,
    p: ProjectRow,
    type: string,
    ownerId: string,
  ) {
    assertProjectEditable(p);
    switch (type) {
      case 'project_shared_document':
        if (ownerId.toLowerCase() !== p.id) throw hidden();
        break;
      case 'uat_package':
        if (one(await sessions(tx, w.scope, p.id, ownerId)).status !== 'sent_to_customer')
          throw hidden();
        break;
      case 'change_request':
        one(await requests(tx, w.scope, p.id, ownerId));
        break;
      default:
        throw hidden();
    }
  }
  createUpload(
    id: string,
    ownerType: string,
    ownerId: string,
    file: Pick<contracts.CreateDocumentBody, 'filename' | 'declaredMime' | 'sizeBytes'>,
  ) {
    return this.writeProject(id, async (tx, w, p) => {
      await this.checkUploadOwner(tx, w, p, ownerType, ownerId);
      const created = await this.uploads.create(tx, { ...file, ownerType, ownerId });
      return {
        ...created,
        uploadPath: `/v1/portal/projects/${p.id}/files/${ownerType}/${ownerId}/${created.documentId}/versions/${created.versionId}/content`,
      };
    });
  }
  async receiveUpload(
    id: string,
    ownerType: string,
    ownerId: string,
    documentId: string,
    versionId: string,
    src: Readable,
    length: number,
  ) {
    const who = await this.readProject(id, async (tx, w, p) => {
      await this.checkUploadOwner(tx, w, p, ownerType, ownerId);
      one(
        await tx
          .select({ id: documents.id })
          .from(documents)
          .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
          .where(
            scoped(w.scope).where(
              documents,
              and(
                eq(documents.id, documentId),
                eq(documents.ownerType, ownerType),
                eq(documents.ownerId, ownerId),
                eq(documentVersions.id, versionId),
                eq(documentVersions.uploadedBy, w.principal.userId),
                isNull(documents.removedAt),
              ),
            ),
          ),
      );
      return w;
    });
    return this.uploads.receiveContent(versionId, src, length, { documentId, who });
  }
  /**
   * The scan state of a file the customer uploaded to this project, a change request or a UAT package of it. The
   * newest version decides, as checkProjectDocument does when the file is later used.
   */
  uploadStatus(id: string, documentId: string) {
    return this.readProject(id, async (tx, w, p) => {
      const doc = one(await customerDocuments(tx, w, eq(documents.id, documentId)));
      switch (doc.ownerType) {
        case 'project_shared_document':
          if (doc.ownerId !== p.id) throw hidden();
          break;
        case 'change_request':
          one(await requests(tx, w.scope, p.id, doc.ownerId));
          break;
        case 'uat_package':
          one(await sessions(tx, w.scope, p.id, doc.ownerId));
          break;
        default:
          throw hidden();
      }
      const newest = toVersionDto(
        one(
          await tx
            .select()
            .from(documentVersions)
            .where(scoped(w.scope).where(documentVersions, eq(documentVersions.documentId, doc.id)))
            .orderBy(desc(documentVersions.version))
            .limit(1),
        ),
      );
      return {
        documentId: doc.id,
        versionId: newest.id,
        status: newest.status,
        scannedAt: newest.scannedAt,
      };
    });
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
      const link = await this.files
        .issueCustomerLink(scope, { projectId: id, documentId, customerPartyId: partyId })
        .catch(async (error: unknown) => {
          if (!(error instanceof NotFoundException)) throw error;
          // Not shared on the project: it may be a file of a UAT package sent to this customer.
          if (!z.guid().safeParse(documentId).success) throw hidden();
          const owner = await this.readProject(id, async (tx, w, p) => {
            const listing = await tx
              .select()
              .from(uatSessions)
              .where(
                scoped(w.scope).where(
                  uatSessions,
                  and(
                    eq(uatSessions.projectId, p.id),
                    ne(uatSessions.status, 'draft'),
                    arrayContains(uatSessions.documentIds, [documentId.toLowerCase()]),
                  ),
                ),
              );
            for (const session of listing) {
              const file = (await uatPackageFiles(tx, w.scope, session)).find(
                (f) => f.documentId === documentId.toLowerCase(),
              );
              if (file) return { ownerType: file.ownerType, ownerId: file.ownerId };
            }
            throw hidden();
          });
          return this.uploads.issueLinkForOwner(scope, owner, documentId);
        });
      await visible(); // Cancellation or transfer during signing must hide the link.
      return link;
    } catch (error) {
      if (error instanceof NotFoundException) throw hidden();
      throw error;
    }
  }
  requests(id: string) {
    return this.readProject(id, async (tx, w, p) =>
      (await requests(tx, w.scope, p.id)).map((row) => portalChangeRequest(dto(row))),
    );
  }
  request(id: string, crId: string) {
    return this.readProject(id, async (tx, w, p) =>
      portalChangeRequest(dto(one(await requests(tx, w.scope, p.id, crId)))),
    );
  }
  sessions(id: string) {
    return this.readProject(id, async (tx, w, p) =>
      Promise.all((await sessions(tx, w.scope, p.id)).map((s) => portalUatSession(tx, w.scope, s))),
    );
  }
  session(id: string, sessionId: string) {
    return this.readProject(id, async (tx, w, p) =>
      portalUatSession(tx, w.scope, one(await sessions(tx, w.scope, p.id, sessionId))),
    );
  }

  signMilestone(id: string, milestoneId: string, body: contracts.PortalMilestoneSignOffBody) {
    return this.writeProject(id, async (tx, w, p) => {
      const before = one(await milestones(tx, w.scope, p.id, milestoneId));
      await customerEvidence(tx, w, [body.signoffDocumentId]);
      await this.delivery.recordMilestoneCustomerSignoff(tx, w.scope, {
        milestoneId,
        signoffDocumentId: body.signoffDocumentId,
        actorUserId: w.principal.userId,
      });
      if (before.status !== 'accepted')
        await this.inform(
          tx,
          p,
          milestoneId,
          'project_milestones',
          'portal.milestone.signed',
          'Customer signed off a milestone',
        );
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
    return this.writeProject(
      id,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.project.comment', key, body: { projectId: p.id, ...body } },
            async () => {
              assertProjectEditable(p);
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
    return this.writeProject(
      id,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.project.share', key, body: { projectId: p.id, ...body } },
            async () => {
              assertProjectEditable(p);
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
    return this.writeProject(
      id,
      async (tx, w, p) =>
        (
          await withIdempotency(
            tx,
            { command: 'portal.change_request.submit', key, body: { projectId: p.id, ...body } },
            async () => {
              assertProjectEditable(p);
              await customerEvidence(tx, w, body.documentIds);
              return {
                status: 201,
                response: await this.changes.submitChangeRequest(tx, w.scope, w.actor, {
                  ...body,
                  origin: 'portal',
                  projectId: p.id,
                  customerPartyId: w.partyId,
                  requestedByUserId: w.principal.userId,
                }),
              };
            },
          )
        ).response,
    );
  }
  decide(
    id: string,
    crId: string,
    body: z.infer<typeof contracts.DecidePortalChangeRequestBodySchema>,
  ) {
    return this.writeProject(id, async (tx, w, p) => {
      one(await requests(tx, w.scope, p.id, crId));
      assertProjectEditable(p);
      await customerEvidence(tx, w, [body.signedAddendumDocumentId]);
      return this.changes.recordCustomerCrDecision(tx, w.scope, w.actor, {
        ...body,
        changeRequestId: crId,
        actorUserId: w.principal.userId,
        customerPartyId: w.partyId,
      });
    });
  }
  /**
   * The route asks for `portal.project.comment`. An observation is written on a UAT package the caller must be able to
   * read, so `portal.project.read` is checked here as well: a route names one permission.
   */
  observe(id: string, sessionId: string, body: contracts.UatObservationInput, key: string) {
    const read = can(this.customer().principal, 'portal.project.read');
    if (!read.allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: read.reason,
      });
    return this.writeProject(id, async (tx, w, p) => {
      one(await sessions(tx, w.scope, p.id, sessionId));
      return (
        await withIdempotency(
          tx,
          { command: 'portal.uat.observe', key, body: { projectId: p.id, sessionId, ...body } },
          async () => {
            assertProjectEditable(p);
            await customerEvidence(tx, w, body.documentIds);
            const response = contracts.PortalUatSessionSchema.shape.observations.element.parse(
              await this.acceptance.addUatObservation(tx, w.scope, w.actor, {
                ...body,
                sessionId,
                customerPartyId: w.partyId,
              }),
            );
            await this.inform(
              tx,
              p,
              response.id,
              'uat_observations',
              'portal.uat.observed',
              'Customer logged a UAT observation',
            );
            return { status: 201, response };
          },
        )
      ).response;
    });
  }
  signUat(
    id: string,
    sessionId: string,
    body: z.infer<typeof contracts.PortalUatSignOffBodySchema>,
  ) {
    return this.writeProject(id, async (tx, w, p) => {
      one(await sessions(tx, w.scope, p.id, sessionId));
      assertProjectEditable(p);
      await customerEvidence(tx, w, [
        body.signedDocumentId,
        ...body.observations.flatMap((o) => o.documentIds),
      ]);
      const signed = await this.acceptance.recordCustomerUatDecision(tx, w.scope, w.actor, {
        ...body,
        sessionId,
        customerPartyId: w.partyId,
      });
      await this.inform(
        tx,
        p,
        sessionId,
        'uat_sessions',
        'portal.uat.signed',
        'Customer recorded a UAT decision',
      );
      return signed;
    });
  }
}
