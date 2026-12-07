// ContractDocumentService (C14): a staff member downloads the rendered PDF of a contract version, or puts a given-up
// render back in the queue. Copied from QuotationDocumentService with the contract's codes:
// - the link comes from DocumentsService.issueLinkForOwner, which refuses unless the newest upload is `clean`;
// - not rendered yet, a failed render with tries left, or a file awaiting its scan: 409 contract_pdf_not_ready;
// - a render given up after its last try, or a file removed, infected, rejected or failed its scan: 503
//   contract_pdf_unavailable (section 15 choice 2: the ledger has no 424 for contracts);
// - the version is read in the caller's entity under scopeWhereFor on the contract, so another entity's version, or
//   another owner's under `own` scope, is a 404;
// - retry needs contract.draft and a given-up render of a version that left draft; it resets the render in one
//   conditional UPDATE, audited. No nudge: the render job takes it on its next pass.
import type { ContractPdfRetryDto, SignedLinkDto } from '@bos/contracts';
import { contracts, contractVersions } from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, gte, notInArray } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { MAX_RENDER_ATTEMPTS } from '../quotations/render/render-retry';
import { CONTRACT_VERSION_OWNER_TYPE } from './contract-document.policy';
import {
  contractNotFound,
  pdfNotReady,
  pdfRetryNotNeeded,
  pdfUnavailable,
} from './contracts.errors';
import { assertStaff, ContractsCaller } from './contracts.service';

const versionNotFound = () => contractNotFound('Contract version not found');
const NOT_RENDERABLE = ['draft', 'returned', 'discarded'] as const;

const givenUp = (v: { renderState: string; renderAttempts: number }) =>
  v.renderState === 'failed' && v.renderAttempts >= MAX_RENDER_ATTEMPTS;

@Injectable()
export class ContractDocumentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
  ) {}

  /** The version of this contract when `p` may act on the contract with `action`; undefined otherwise. */
  private async head(
    tx: DbTransaction,
    p: Principal,
    contractId: string,
    versionId: string,
    action: 'contract.read' | 'contract.draft',
  ) {
    const [row] = await tx
      .select({
        tenantId: contractVersions.tenantId,
        organizationId: contractVersions.organizationId,
        status: contractVersions.status,
        renderedDocumentId: contractVersions.renderedDocumentId,
        renderState: contractVersions.renderState,
        renderAttempts: contractVersions.renderAttempts,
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
      .where(
        and(
          scopeWhereFor(p, contracts, action),
          eq(contracts.id, contractId),
          eq(contractVersions.id, versionId),
        ),
      )
      .limit(1);
    return row;
  }

  /** A signed link to the rendered PDF of one version, issued after the read transaction closes. */
  async link(contractId: string, versionId: string): Promise<SignedLinkDto> {
    const { scope, actor, principal } = this.caller.current();
    assertStaff(principal);
    const head = await withTx(
      this.db,
      scope,
      actor,
      (tx) => this.head(tx, principal, contractId, versionId, 'contract.read'),
      READ_ONLY,
    );
    if (head === undefined) throw versionNotFound();
    if (givenUp(head)) throw pdfUnavailable();
    const documentId = head.renderedDocumentId;
    if (head.renderState !== 'rendered' || documentId === null) throw pdfNotReady();
    const entity = {
      tenantId: head.tenantId,
      organizationId: head.organizationId,
    };
    const owner = {
      ownerType: CONTRACT_VERSION_OWNER_TYPE,
      ownerId: versionId,
    };

    // issueLinkForOwner answers one 404 for every refusal, so the newest upload of the document decides first.
    const uploads = (await this.documents.listForOwner(entity, owner.ownerType, owner.ownerId))
      .filter((v) => v.documentId === documentId)
      .sort((a, b) => b.version - a.version);
    const newest = uploads[0];
    if (newest === undefined) throw pdfUnavailable();
    if (newest.status === 'awaiting_content' || newest.status === 'quarantined')
      throw pdfNotReady();
    if (newest.status !== 'clean') throw pdfUnavailable();
    try {
      return await this.documents.issueLinkForOwner(entity, owner, documentId);
    } catch (error) {
      if (error instanceof NotFoundException) throw pdfUnavailable();
      throw error;
    }
  }

  /**
   * Puts a given-up render back in the queue: 202 `{ state: 'queued' }`; 409 when there is nothing to retry. A replay
   * of the same Idempotency-Key answers the first 202 again instead of a 409.
   */
  async retry(
    contractId: string,
    versionId: string,
    idempotencyKey: string,
  ): Promise<ContractPdfRetryDto> {
    const { scope, actor, principal } = this.caller.current();
    assertStaff(principal);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        { command: 'contract.pdf_retry', key: idempotencyKey, body: { contractId, versionId } },
        async () => {
          await this.requeue(tx, principal, contractId, versionId);
          return { status: 202, response: { state: 'queued' as const } };
        },
      ),
    );
    return done.response;
  }

  private async requeue(
    tx: DbTransaction,
    principal: Principal,
    contractId: string,
    versionId: string,
  ): Promise<void> {
    const head = await this.head(tx, principal, contractId, versionId, 'contract.draft');
    if (head === undefined) throw versionNotFound();
    if (!givenUp(head) || (NOT_RENDERABLE as readonly string[]).includes(head.status)) {
      throw pdfRetryNotNeeded();
    }
    const moved = await tx
      .update(contractVersions)
      .set({ renderState: 'none', renderAttempts: 0, updatedAt: new Date() })
      .where(
        and(
          eq(contractVersions.tenantId, head.tenantId),
          eq(contractVersions.organizationId, head.organizationId),
          eq(contractVersions.id, versionId),
          eq(contractVersions.renderState, 'failed'),
          gte(contractVersions.renderAttempts, MAX_RENDER_ATTEMPTS),
          notInArray(contractVersions.status, [...NOT_RENDERABLE]),
        ),
      )
      .returning({ id: contractVersions.id });
    if (moved.length !== 1) throw pdfRetryNotNeeded();
    await this.audit.record(tx, {
      action: 'contract_version.pdf_retry_requested',
      entityType: 'contract_versions',
      entityId: versionId,
      before: { renderState: 'failed', renderAttempts: head.renderAttempts },
      after: { renderState: 'none', renderAttempts: 0 },
    });
  }
}
