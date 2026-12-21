import {
  CONTRACT_CONSENT_TEXT,
  CONTRACT_CONSENT_TEXT_VERSION,
  type PortalContractDto,
  type PortalContractListItem,
  type PortalContractState,
  type PortalListQuery,
  type SignedLinkDto,
} from '@bos/contracts';
import {
  CONTRACT_SIGNATURE_OPEN_STATUSES,
  contractSignatureEvents,
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  requestTx,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readBranding } from '../../../platform/settings/company-branding';
import { assertCustomerCaller, PortalCaller } from '../../portal/portal.caller';
import { pdfNotReady, contractNotFound } from '../contracts.errors';
import { CONTRACTS_CLOCK } from '../contracts.service';
import { InAppESign } from '../esign/in-app-esign';
import {
  issueCleanVersionLink,
  newestRequestOfVersion,
  openRequestOfVersion,
} from '../esign/sign-step';
import { DocumentsService } from '../../../platform/documents/documents.service';

const visibleSelect = {
  contractId: contracts.id,
  number: contracts.number,
  title: contracts.title,
  contractType: contracts.contractType,
  contractStatus: contracts.status,
  versionId: contractVersions.id,
  versionStatus: contractVersions.status,
  versionNo: contractVersions.versionNo,
  signedAt: contractVersions.signedAt,
  renderedSha256: contractVersions.renderedSha256,
  renderedDocumentId: contractVersions.renderedDocumentId,
  signedCopyDocumentId: contractVersions.signedCopyDocumentId,
  effectiveTo: contracts.effectiveTo,
};

type VisibleRow = {
  contractId: string;
  number: string;
  title: string;
  contractType: string;
  contractStatus: string;
  versionId: string;
  versionStatus: string;
  versionNo: number;
  signedAt: Date | null;
  renderedSha256: Buffer | null;
  renderedDocumentId: string | null;
  signedCopyDocumentId: string | null;
  effectiveTo: string | null;
};

const visibleVersion = sql`(
  ${contractVersions.status} IN ('out_for_signature', 'signed', 'declined', 'expired')
  OR (${contractVersions.status} = 'superseded' AND ${contractVersions.signedAt} IS NOT NULL)
)`;
const noNewerVisibleVersion = sql`NOT EXISTS (
  SELECT 1 FROM app.contract_versions newer
  WHERE newer.tenant_id = ${contractVersions.tenantId}
    AND newer.organization_id = ${contractVersions.organizationId}
    AND newer.contract_id = ${contractVersions.contractId}
    AND newer.version_no > ${contractVersions.versionNo}
    AND (newer.status IN ('out_for_signature', 'signed', 'declined', 'expired')
      OR (newer.status = 'superseded' AND newer.signed_at IS NOT NULL))
)`;

export function portalStateOf(
  version: { status: string; signedAt: Date | null },
  contractStatus: string,
): PortalContractState | null {
  if (version.status === 'out_for_signature') return 'awaiting_signature';
  if (version.status === 'signed' || (version.status === 'superseded' && version.signedAt !== null))
    return contractStatus === 'expired' || contractStatus === 'terminated' ? 'ended' : 'signed';
  if (version.status === 'declined') return 'declined';
  if (version.status === 'expired') return 'expired';
  return null;
}

@Injectable()
export class PortalContractsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PortalCaller,
    private readonly documents: DocumentsService,
    private readonly esign: InAppESign,
    @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: PortalListQuery): Promise<{ rows: PortalContractListItem[]; total: number }> {
    const { partyId, scope, actor } = this.portalCaller();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where = and(
          eq(contracts.tenantId, scope.tenantId),
          eq(contracts.organizationId, scope.organizationId),
          eq(contracts.customerPartyId, partyId),
          eq(contractVersions.tenantId, scope.tenantId),
          eq(contractVersions.organizationId, scope.organizationId),
          visibleVersion,
          noNewerVisibleVersion,
        );
        const rows = await tx
          .select(visibleSelect)
          .from(contracts)
          .innerJoin(
            contractVersions,
            and(
              eq(contractVersions.tenantId, contracts.tenantId),
              eq(contractVersions.organizationId, contracts.organizationId),
              eq(contractVersions.contractId, contracts.id),
            ),
          )
          .where(where)
          .orderBy(desc(contracts.createdAt), desc(contracts.id))
          .limit(query.limit)
          .offset((query.page - 1) * query.limit);
        const [counted] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(contracts)
          .innerJoin(
            contractVersions,
            and(
              eq(contractVersions.tenantId, contracts.tenantId),
              eq(contractVersions.organizationId, contracts.organizationId),
              eq(contractVersions.contractId, contracts.id),
            ),
          )
          .where(where);
        const requests = rows.length
          ? await tx
              .select({
                id: contractSignatureRequests.id,
                versionId: contractSignatureRequests.contractVersionId,
                sentAt: contractSignatureRequests.sentAt,
              })
              .from(contractSignatureRequests)
              .where(
                and(
                  eq(contractSignatureRequests.tenantId, scope.tenantId),
                  eq(contractSignatureRequests.organizationId, scope.organizationId),
                  inArray(
                    contractSignatureRequests.contractVersionId,
                    rows.map((row) => row.versionId),
                  ),
                ),
              )
              .orderBy(desc(contractSignatureRequests.sentAt), desc(contractSignatureRequests.id))
          : [];
        const newestRequestAt = new Map<string, Date>();
        for (const request of requests) {
          if (!newestRequestAt.has(request.versionId))
            newestRequestAt.set(request.versionId, request.sentAt);
        }
        return {
          rows: rows.flatMap((row) => {
            const state = portalStateOf(
              { status: row.versionStatus, signedAt: row.signedAt },
              row.contractStatus,
            );
            if (state === null) return [];
            return [
              {
                id: row.contractId,
                number: row.number,
                title: row.title,
                contractType: row.contractType,
                state,
                sentAt: newestRequestAt.get(row.versionId)?.toISOString() ?? null,
                signedAt: row.signedAt?.toISOString() ?? null,
                effectiveTo: row.effectiveTo,
              },
            ];
          }),
          total: counted?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async get(contractId: string): Promise<PortalContractDto> {
    const { p, partyId, scope, actor } = this.portalCaller();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.visibleContract(tx, scope, partyId, contractId);
        const request = await newestRequestOfVersion(tx, scope, row.versionId);
        const status = request === undefined ? null : request.status;
        const open =
          status !== null &&
          (CONTRACT_SIGNATURE_OPEN_STATUSES as readonly string[]).includes(status);
        const signing =
          request === undefined ? null : await this.esign.status(tx, scope, request.id, p.userId);
        const signers = signing?.signers ?? [];
        const callerSigner = signers.find((signer) => signer.isCaller);
        const next = open ? signers.find((signer) => signer.status === 'pending') : undefined;
        const mayAct = can(p, 'portal.contract.sign').allowed;
        const isTurn = open && callerSigner?.status === 'pending' && next?.id === callerSigner.id;
        const branding = await readBranding(tx, scope);
        const state = portalStateOf(
          { status: row.versionStatus, signedAt: row.signedAt },
          row.contractStatus,
        );
        if (state === null) throw contractNotFound();
        return {
          id: row.contractId,
          number: row.number,
          title: row.title,
          contractType: row.contractType as PortalContractDto['contractType'],
          state,
          sentAt: request?.sentAt.toISOString() ?? null,
          signedAt: row.signedAt?.toISOString() ?? null,
          effectiveTo: row.effectiveTo,
          documentSha256: row.renderedSha256?.toString('hex') ?? null,
          expiresAt: open ? request!.expiresAt.toISOString() : null,
          signers,
          canSign: Boolean(isTurn && mayAct),
          canDecline: Boolean(open && callerSigner?.status === 'pending' && mayAct),
          consentText: CONTRACT_CONSENT_TEXT,
          consentTextVersion: CONTRACT_CONSENT_TEXT_VERSION,
          signerName: callerSigner?.name ?? null,
          signerTitle: callerSigner?.title ?? null,
          companyName: branding.displayName ?? '',
        };
      },
      READ_ONLY,
    );
  }

  async recordViewed(contractId: string): Promise<void> {
    const { p, partyId, scope, actor } = this.portalCaller();
    await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.visibleContract(tx, scope, partyId, contractId);
      const request = await openRequestOfVersion(tx, scope, row.versionId, false);
      if (request === undefined) return;
      const [signer] = await tx
        .select({ id: contractSigners.id, status: contractSigners.status })
        .from(contractSigners)
        .where(
          and(
            eq(contractSigners.tenantId, scope.tenantId),
            eq(contractSigners.organizationId, scope.organizationId),
            eq(contractSigners.requestId, request.id),
            eq(contractSigners.userId, p.userId),
          ),
        )
        .limit(1)
        .for('update');
      if (signer === undefined || signer.status !== 'pending') return;
      const existing = await tx
        .select({ id: contractSignatureEvents.id })
        .from(contractSignatureEvents)
        .where(
          and(
            eq(contractSignatureEvents.tenantId, scope.tenantId),
            eq(contractSignatureEvents.organizationId, scope.organizationId),
            eq(contractSignatureEvents.requestId, request.id),
            eq(contractSignatureEvents.signerId, signer.id),
            eq(contractSignatureEvents.kind, 'viewed'),
          ),
        )
        .limit(1);
      if (existing.length > 0) return;
      await this.esign.recordEvent(tx, scope, {
        requestId: request.id,
        signerId: signer.id,
        kind: 'viewed',
        actor,
        at: this.clock(),
      });
    });
  }

  async pdfLink(contractId: string): Promise<SignedLinkDto> {
    const { partyId, scope, actor } = this.portalCaller();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.visibleContract(tx, scope, partyId, contractId);
        const documentId = row.signedCopyDocumentId ?? row.renderedDocumentId;
        if (documentId === null) throw pdfNotReady();
        return issueCleanVersionLink(tx, scope, this.documents, row.versionId, documentId);
      },
      READ_ONLY,
    );
  }

  private portalCaller() {
    const p = this.caller.current();
    assertCustomerCaller(p);
    const { scope, actor } = requestTx();
    return { p, partyId: p.partyId!, scope, actor };
  }

  private async visibleContract(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
    contractId: string,
  ): Promise<VisibleRow> {
    const [row] = await tx
      .select(visibleSelect)
      .from(contracts)
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contracts.tenantId),
          eq(contractVersions.organizationId, contracts.organizationId),
          eq(contractVersions.contractId, contracts.id),
        ),
      )
      .where(
        and(
          eq(contracts.tenantId, scope.tenantId),
          eq(contracts.organizationId, scope.organizationId),
          eq(contracts.customerPartyId, partyId),
          eq(contracts.id, contractId),
          visibleVersion,
          noNewerVisibleVersion,
        ),
      )
      .limit(1);
    if (row === undefined) throw contractNotFound();
    return row;
  }
}
