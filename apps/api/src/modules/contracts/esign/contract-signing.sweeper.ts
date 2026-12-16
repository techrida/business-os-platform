import { createHash } from 'node:crypto';

import { TemplateSnapshotSchema, type ContractClause } from '@bos/contracts';
import {
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
  customers,
  documents,
  documentVersions,
  organizations,
} from '@bos/db';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { type Actor, READ_ONLY, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  CONTRACT_SIGNING_COPY_EVERY_MS,
  CONTRACT_SIGNING_COPY_JOB,
  CONTRACT_SIGNING_REMINDER_DAYS,
} from './esign.constants';
import { CONTRACT_SIGNER_OWNER_TYPE } from './signer-owner.policy';
import { CONTRACT_SIGNED_HOOK, type ContractSignedHook } from './esign.adapter';
import { InAppESign } from './in-app-esign';
import { nextPendingSigner, notifyTurn, signingContext } from './sign-step';
import { CONTRACT_VERSION_OWNER_TYPE } from '../contract-document.policy';
import { contractPdfFilename } from '../render/contract-html';
import { runContractDates } from '../links/contract-dates';
import {
  executedCopyGate,
  renderExecutedCopyHtml,
  type DrawnSignatureState,
  type ExecutedCopySigner,
} from './executed-copy';

export const CONTRACT_SIGNING_QUEUE = 'contract-signing';
export const CONTRACT_SIGNING_SWEEP_JOB = 'contract-signing.sweep';
/** The job name after `system:` in the actor id. */
export const CONTRACT_SIGNING_JOB_PREFIX = 'contract-signing';
export const CONTRACT_SIGNING_EVERY_MS = 3_600_000;
export const CONTRACT_SIGNING_BATCH = 50;
export const CONTRACT_SIGNING_PDF = Symbol('CONTRACT_SIGNING_PDF');
export const CONTRACT_SIGNING_CLOCK = Symbol('CONTRACT_SIGNING_CLOCK');

type PdfRenderer = { htmlToPdf(html: string): Promise<Buffer> };
@Injectable()
export class ContractSigningSweeper {
  private readonly logger = new Logger(ContractSigningSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly esign: InAppESign,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly documents: DocumentsService,
    @Inject(CONTRACT_SIGNING_PDF) private readonly pdf: PdfRenderer,
    @Optional()
    @Inject(CONTRACT_SIGNED_HOOK)
    private readonly signedHook: ContractSignedHook | null = null,
    @Optional()
    @Inject(CONTRACT_SIGNING_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async sweep(
    tenantScope?: TxScope,
    tenantActor?: Actor,
  ): Promise<{
    expired: number;
    reminded: number;
    started: number;
    ended: number;
    endNotices: number;
  }> {
    const result = { expired: 0, reminded: 0, started: 0, ended: 0, endNotices: 0 };
    const now = this.clock();
    const runTenant = async (tenantScope: TxScope, actor: Actor) => {
      const expiryCandidates = await this.tenants.runInTenant(
        tenantScope,
        actor,
        (tx) =>
          tx
            .select({
              id: contractSignatureRequests.id,
              tenantId: contractSignatureRequests.tenantId,
              organizationId: contractSignatureRequests.organizationId,
            })
            .from(contractSignatureRequests)
            .where(
              and(
                eq(contractSignatureRequests.tenantId, tenantScope.tenantId),
                inArray(contractSignatureRequests.status, ['sent', 'partially_signed']),
                lte(contractSignatureRequests.expiresAt, now),
              ),
            )
            .orderBy(asc(contractSignatureRequests.expiresAt))
            .limit(CONTRACT_SIGNING_BATCH),
        READ_ONLY,
      );
      for (const candidate of expiryCandidates) {
        const scope = { tenantId: candidate.tenantId, organizationId: candidate.organizationId };
        const expired = await this.tenants.runInTenant(scope, actor, async (tx) => {
          const [request] = await tx
            .update(contractSignatureRequests)
            .set({
              status: 'expired',
              updatedAt: now,
              version: sql`${contractSignatureRequests.version} + 1`,
            })
            .where(
              and(
                eq(contractSignatureRequests.tenantId, scope.tenantId),
                eq(contractSignatureRequests.organizationId, scope.organizationId),
                eq(contractSignatureRequests.id, candidate.id),
                inArray(contractSignatureRequests.status, ['sent', 'partially_signed']),
              ),
            )
            .returning({ contractVersionId: contractSignatureRequests.contractVersionId });
          if (request === undefined) return false;
          await tx
            .update(contractVersions)
            .set({
              status: 'expired',
              updatedAt: now,
              version: sql`${contractVersions.version} + 1`,
            })
            .where(
              and(
                eq(contractVersions.tenantId, scope.tenantId),
                eq(contractVersions.organizationId, scope.organizationId),
                eq(contractVersions.id, request.contractVersionId),
                eq(contractVersions.status, 'out_for_signature'),
              ),
            );
          await this.esign.recordEvent(tx, scope, {
            requestId: candidate.id,
            signerId: null,
            kind: 'expired',
            actor,
            at: now,
          });
          await this.audit.record(tx, {
            action: 'contract_signature.expired',
            entityType: 'contract_signature_requests',
            entityId: candidate.id,
            meta: {},
          });
          const ctx = await signingContext(tx, scope, candidate.id);
          await this.notify.notifyUser(tx, {
            userId: ctx.contract.ownerUserId,
            title: `The signing request for contract ${ctx.contract.number} has expired`,
            body: 'Send it again or record a signed copy.',
            link: `/contracts/${ctx.contract.id}`,
            dedupeKey: `contract.expired:${candidate.id}`,
          });
          return true;
        });
        if (expired) result.expired += 1;
      }

      const reminderLimit = new Date(
        now.getTime() + CONTRACT_SIGNING_REMINDER_DAYS * 24 * 60 * 60 * 1000,
      );
      const reminderCandidates = await this.tenants.runInTenant(
        tenantScope,
        actor,
        (tx) =>
          tx
            .select({
              id: contractSignatureRequests.id,
              tenantId: contractSignatureRequests.tenantId,
              organizationId: contractSignatureRequests.organizationId,
            })
            .from(contractSignatureRequests)
            .where(
              and(
                eq(contractSignatureRequests.tenantId, tenantScope.tenantId),
                inArray(contractSignatureRequests.status, ['sent', 'partially_signed']),
                isNull(contractSignatureRequests.remindedAt),
                lte(contractSignatureRequests.expiresAt, reminderLimit),
                sql`${contractSignatureRequests.expiresAt} > ${now}`,
              ),
            )
            .orderBy(asc(contractSignatureRequests.expiresAt))
            .limit(CONTRACT_SIGNING_BATCH),
        READ_ONLY,
      );
      for (const candidate of reminderCandidates) {
        const scope = { tenantId: candidate.tenantId, organizationId: candidate.organizationId };
        const reminded = await this.tenants.runInTenant(scope, actor, async (tx) => {
          const [request] = await tx
            .update(contractSignatureRequests)
            .set({
              remindedAt: now,
              updatedAt: now,
              version: sql`${contractSignatureRequests.version} + 1`,
            })
            .where(
              and(
                eq(contractSignatureRequests.tenantId, scope.tenantId),
                eq(contractSignatureRequests.organizationId, scope.organizationId),
                eq(contractSignatureRequests.id, candidate.id),
                inArray(contractSignatureRequests.status, ['sent', 'partially_signed']),
                isNull(contractSignatureRequests.remindedAt),
              ),
            )
            .returning({ id: contractSignatureRequests.id });
          if (request === undefined) return false;
          const [openRequest] = await tx
            .select()
            .from(contractSignatureRequests)
            .where(
              and(
                eq(contractSignatureRequests.tenantId, scope.tenantId),
                eq(contractSignatureRequests.organizationId, scope.organizationId),
                eq(contractSignatureRequests.id, candidate.id),
              ),
            )
            .limit(1);
          if (openRequest === undefined) return false;
          const next = await nextPendingSigner(tx, scope, candidate.id);
          const ctx = await signingContext(tx, scope, candidate.id);
          await notifyTurn(
            tx,
            scope,
            { esign: this.esign, audit: this.audit, notify: this.notify },
            {
              request: openRequest,
              signer: next,
              ctx,
              reminder: true,
              dedupeSuffix: '',
            },
          );
          await this.esign.recordEvent(tx, scope, {
            requestId: candidate.id,
            signerId: next?.id ?? null,
            kind: 'reminded',
            actor,
            at: now,
          });
          await this.audit.record(tx, {
            action: 'contract_signature.reminded',
            entityType: 'contract_signature_requests',
            entityId: candidate.id,
            meta: { signerId: next?.id ?? null },
          });
          return true;
        });
        if (reminded) result.reminded += 1;
      }

      const dates = await runContractDates(
        { tenants: this.tenants, audit: this.audit, notify: this.notify },
        tenantScope,
        actor,
        now,
      );
      result.started += dates.started;
      result.ended += dates.ended;
      result.endNotices += dates.endNotices;
    };
    if (tenantScope !== undefined && tenantActor !== undefined)
      await runTenant(tenantScope, tenantActor);
    else await this.tenants.forEachTenant(CONTRACT_SIGNING_JOB_PREFIX, runTenant);
    await this.notify.nudge();
    return result;
  }

  async copies(
    tenantScope?: TxScope,
    tenantActor?: Actor,
  ): Promise<{ made: number; failed: number; skipped: number; waiting: number; blocked: number }> {
    const result = { made: 0, failed: 0, skipped: 0, waiting: 0, blocked: 0 };
    const now = this.clock();
    const runTenant = async (tenantScope: TxScope, actor: Actor) => {
      const candidates = await this.tenants.runInTenant(
        tenantScope,
        actor,
        (tx) =>
          tx
            .select({
              id: contractSignatureRequests.id,
              tenantId: contractSignatureRequests.tenantId,
              organizationId: contractSignatureRequests.organizationId,
            })
            .from(contractSignatureRequests)
            .where(
              and(
                eq(contractSignatureRequests.tenantId, tenantScope.tenantId),
                eq(contractSignatureRequests.status, 'completed'),
                isNull(contractSignatureRequests.completedDocumentId),
                isNull(contractSignatureRequests.copyBlockedAt),
              ),
            )
            .orderBy(asc(contractSignatureRequests.completedAt))
            .limit(CONTRACT_SIGNING_BATCH),
        READ_ONLY,
      );
      for (const candidate of candidates) {
        const scope = { tenantId: candidate.tenantId, organizationId: candidate.organizationId };
        try {
          const source = await this.tenants.runInTenant(
            scope,
            actor,
            async (tx) => {
              const [request] = await tx
                .select()
                .from(contractSignatureRequests)
                .where(
                  and(
                    eq(contractSignatureRequests.tenantId, scope.tenantId),
                    eq(contractSignatureRequests.organizationId, scope.organizationId),
                    eq(contractSignatureRequests.id, candidate.id),
                  ),
                )
                .limit(1);
              if (request === undefined) return undefined;
              const [row] = await tx
                .select({
                  versionId: contractVersions.id,
                  versionNo: contractVersions.versionNo,
                  clauses: contractVersions.clauses,
                  templateSnapshot: contractVersions.templateSnapshot,
                  submittedTitle: contractVersions.submittedTitle,
                  submittedCustomerName: contractVersions.submittedCustomerName,
                  submittedIssuerName: contractVersions.submittedIssuerName,
                  mergedValues: contractVersions.mergedValues,
                  contractId: contracts.id,
                  number: contracts.number,
                  title: contracts.title,
                  customerPartyId: contracts.customerPartyId,
                  ownerUserId: contracts.ownerUserId,
                  customerName: customers.legalName,
                  issuerName: organizations.legalName,
                })
                .from(contractVersions)
                .innerJoin(
                  contracts,
                  and(
                    eq(contracts.tenantId, contractVersions.tenantId),
                    eq(contracts.organizationId, contractVersions.organizationId),
                    eq(contracts.id, contractVersions.contractId),
                  ),
                )
                .innerJoin(
                  organizations,
                  and(
                    eq(organizations.tenantId, contracts.tenantId),
                    eq(organizations.id, contracts.organizationId),
                  ),
                )
                .leftJoin(
                  customers,
                  and(
                    eq(customers.tenantId, contracts.tenantId),
                    eq(customers.id, contracts.customerPartyId),
                  ),
                )
                .where(
                  and(
                    eq(contractVersions.tenantId, scope.tenantId),
                    eq(contractVersions.organizationId, scope.organizationId),
                    eq(contractVersions.id, request.contractVersionId),
                  ),
                )
                .limit(1);
              if (row === undefined) return undefined;
              const signers = await tx
                .select()
                .from(contractSigners)
                .where(
                  and(
                    eq(contractSigners.tenantId, scope.tenantId),
                    eq(contractSigners.organizationId, scope.organizationId),
                    eq(contractSigners.requestId, request.id),
                  ),
                )
                .orderBy(asc(contractSigners.seq));
              const drawnSigners = signers.filter((signer) => signer.method === 'drawn');
              const imageRows =
                drawnSigners.length === 0
                  ? []
                  : await tx
                      .select({
                        id: documents.id,
                        ownerId: documents.ownerId,
                        status: documentVersions.status,
                      })
                      .from(documents)
                      .leftJoin(
                        documentVersions,
                        and(
                          eq(documentVersions.tenantId, documents.tenantId),
                          eq(documentVersions.organizationId, documents.organizationId),
                          eq(documentVersions.id, documents.currentVersionId),
                        ),
                      )
                      .where(
                        and(
                          eq(documents.tenantId, scope.tenantId),
                          eq(documents.organizationId, scope.organizationId),
                          inArray(
                            documents.id,
                            drawnSigners.flatMap((signer) =>
                              signer.signatureDocumentId ? [signer.signatureDocumentId] : [],
                            ),
                          ),
                          eq(documents.ownerType, CONTRACT_SIGNER_OWNER_TYPE),
                          isNull(documents.removedAt),
                        ),
                      );
              const imageBySigner = new Map<string, string | null>();
              for (const signer of drawnSigners) {
                const image = imageRows.find(
                  (rowImage) =>
                    rowImage.id === signer.signatureDocumentId && rowImage.ownerId === signer.id,
                );
                imageBySigner.set(signer.id, image?.status ?? null);
              }
              const drawn: DrawnSignatureState[] = drawnSigners.map((signer) => ({
                signerId: signer.id,
                status: (imageBySigner.get(signer.id) as DrawnSignatureState['status']) ?? null,
              }));
              return { request, row, signers, drawn };
            },
            READ_ONLY,
          );
          if (source === undefined)
            throw new Error('completed signing request has no contract version');
          const gate = executedCopyGate(source.drawn);
          if (gate.kind === 'wait') {
            result.waiting += 1;
            continue;
          }
          if (gate.kind === 'blocked') {
            const blocked = await this.tenants.runInTenant(scope, actor, async (tx) => {
              const [row] = await tx
                .update(contractSignatureRequests)
                .set({
                  copyBlockedAt: now,
                  updatedAt: now,
                  version: sql`${contractSignatureRequests.version} + 1`,
                })
                .where(
                  and(
                    eq(contractSignatureRequests.tenantId, scope.tenantId),
                    eq(contractSignatureRequests.organizationId, scope.organizationId),
                    eq(contractSignatureRequests.id, candidate.id),
                    isNull(contractSignatureRequests.completedDocumentId),
                    isNull(contractSignatureRequests.copyBlockedAt),
                  ),
                )
                .returning({ id: contractSignatureRequests.id });
              if (row === undefined) return false;
              await this.esign.recordEvent(tx, scope, {
                requestId: candidate.id,
                signerId: gate.signerId,
                kind: 'provider_event',
                actor,
                at: now,
                payload: { step: 'executed_copy_blocked', documentStatus: gate.documentStatus },
              });
              await this.audit.record(tx, {
                action: 'contract_signature.executed_copy_blocked',
                entityType: 'contract_signature_requests',
                entityId: candidate.id,
                meta: { signerId: gate.signerId, documentStatus: gate.documentStatus },
              });
              const ctx = await signingContext(tx, scope, candidate.id);
              const n = {
                title: `The signed copy of contract ${ctx.contract.number} could not be made`,
                body: 'A drawn signature did not pass the virus scan. Send the contract again or record a signed copy.',
                link: `/contracts/${ctx.contract.id}`,
                dedupeKey: `contract.executed_copy_blocked:${candidate.id}`,
              };
              await this.notify.notifyUser(tx, { userId: ctx.contract.ownerUserId, ...n });
              await this.notify.notifyRole(tx, 'finance', n);
              return true;
            });
            if (blocked) result.blocked += 1;
            continue;
          }

          const row = source.row;
          const snapshot = TemplateSnapshotSchema.parse(row.templateSnapshot);
          const title =
            row.submittedTitle ??
            (row.mergedValues as Record<string, unknown> | null)?.['contract.title'] ??
            row.title;
          const customerName =
            row.submittedCustomerName ??
            (row.mergedValues as Record<string, unknown> | null)?.['customer.legal_name'] ??
            row.customerName;
          const issuerName =
            row.submittedIssuerName ??
            (row.mergedValues as Record<string, unknown> | null)?.['issuer.legal_name'] ??
            row.issuerName;
          if (
            typeof title !== 'string' ||
            typeof customerName !== 'string' ||
            typeof issuerName !== 'string'
          ) {
            throw new Error('contract version has no submitted title or party labels');
          }
          const completedAt = source.request.completedAt;
          if (completedAt === null)
            throw new Error('completed signing request has no completion timestamp');
          const contract = {
            number: row.number,
            title,
            versionNo: row.versionNo,
            issuerLegalName: issuerName,
            customerLegalName: customerName,
            clauses: row.clauses as ContractClause[],
            signature: snapshot.signatureBlock,
            sample: false,
          };
          const signers: ExecutedCopySigner[] = source.signers.map((signer) => {
            if (signer.signedAt === null)
              throw new Error('completed signing request has an unsigned signer');
            return {
              seq: signer.seq,
              party: signer.party,
              name: signer.name,
              title: signer.title,
              method: signer.method ?? 'typed',
              typedName: signer.typedName,
              signedAt: signer.signedAt.toISOString(),
              ip: signer.ip,
              consentTextVersion: signer.consentTextVersion,
            };
          });
          const html = renderExecutedCopyHtml({
            contract,
            signedDocumentSha256Hex: source.request.documentSha256.toString('hex'),
            requestId: candidate.id,
            completedAt: completedAt.toISOString(),
            signers,
          });
          const bytes = await this.pdf.htmlToPdf(html);
          const file = {
            filename: contractPdfFilename(row.number, row.versionNo).replace('.pdf', '-signed.pdf'),
            declaredMime: 'application/pdf',
            bytes,
          };
          const created = await this.tenants.runInTenant(scope, actor, (tx) =>
            this.documents.createGenerated(
              tx,
              { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: row.versionId },
              file,
            ),
          );
          await this.documents.receiveGenerated(created, file, { scope, actor });
          const sha256 = createHash('sha256').update(bytes).digest();
          const marked = await this.tenants.runInTenant(scope, actor, async (tx) => {
            const [request] = await tx
              .update(contractSignatureRequests)
              .set({
                completedDocumentId: created.documentId,
                completedSha256: sha256,
                updatedAt: now,
                version: sql`${contractSignatureRequests.version} + 1`,
              })
              .where(
                and(
                  eq(contractSignatureRequests.tenantId, scope.tenantId),
                  eq(contractSignatureRequests.organizationId, scope.organizationId),
                  eq(contractSignatureRequests.id, candidate.id),
                  isNull(contractSignatureRequests.completedDocumentId),
                  isNull(contractSignatureRequests.copyBlockedAt),
                ),
              )
              .returning({ id: contractSignatureRequests.id });
            if (request === undefined) return false;
            await tx
              .update(contractVersions)
              .set({
                signedCopyDocumentId: created.documentId,
                updatedAt: now,
                version: sql`${contractVersions.version} + 1`,
              })
              .where(
                and(
                  eq(contractVersions.tenantId, scope.tenantId),
                  eq(contractVersions.organizationId, scope.organizationId),
                  eq(contractVersions.id, row.versionId),
                  isNull(contractVersions.signedCopyDocumentId),
                ),
              );
            await this.esign.recordEvent(tx, scope, {
              requestId: candidate.id,
              signerId: null,
              kind: 'provider_event',
              actor,
              at: now,
              payload: { step: 'executed_copy', sha256: sha256.toString('hex') },
            });
            await this.signedHook?.onVersionSigned(tx, scope, actor, {
              contractId: row.contractId,
              versionId: row.versionId,
              documentId: created.documentId,
              signedVia: 'in_app',
              requestId: candidate.id,
            });
            return true;
          });
          if (marked) result.made += 1;
          else result.skipped += 1;
        } catch (error) {
          this.logger.warn(
            `executed copy failed: request=${candidate.id} kind=${error instanceof Error ? error.name : 'unknown'}`,
          );
          result.failed += 1;
        }
      }
    };
    if (tenantScope !== undefined && tenantActor !== undefined)
      await runTenant(tenantScope, tenantActor);
    else await this.tenants.forEachTenant(CONTRACT_SIGNING_JOB_PREFIX, runTenant);
    if (result.blocked > 0) await this.notify.nudge();
    return result;
  }
}

@Processor(CONTRACT_SIGNING_QUEUE)
export class ContractSigningProcessor extends WorkerHost {
  constructor(
    private readonly sweeper: ContractSigningSweeper,
    private readonly tenants: TenantRunner,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === CONTRACT_SIGNING_SWEEP_JOB) {
      const result = await this.tenants.forEachTenant(
        CONTRACT_SIGNING_JOB_PREFIX,
        async (scope, actor) => {
          await this.sweeper.sweep(scope, actor);
        },
      );
      assertSweepSucceeded(job.name, result);
      return;
    }
    if (job.name === CONTRACT_SIGNING_COPY_JOB) {
      const result = await this.tenants.forEachTenant(
        CONTRACT_SIGNING_JOB_PREFIX,
        async (scope, actor) => {
          await this.sweeper.copies(scope, actor);
        },
      );
      assertSweepSucceeded(job.name, result);
      return;
    }
    throw new Error(`Unknown contract signing job: ${job.name}`);
  }
}

@Injectable()
export class ContractSigningScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(CONTRACT_SIGNING_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      CONTRACT_SIGNING_SWEEP_JOB,
      { every: CONTRACT_SIGNING_EVERY_MS },
      { name: CONTRACT_SIGNING_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
    await this.queue.upsertJobScheduler(
      CONTRACT_SIGNING_COPY_JOB,
      { every: CONTRACT_SIGNING_COPY_EVERY_MS },
      { name: CONTRACT_SIGNING_COPY_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
