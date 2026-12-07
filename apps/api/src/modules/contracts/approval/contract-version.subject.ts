// The contract_version approval subject (P7 unit C15): what a decided approval does to the contract version it was
// about. Before the outcome is recorded, the version is locked and its clauses and merged values are hashed again; a
// version whose hash no longer matches the one stored at submit is refused, which rolls the decision back.
// Registered by ContractsModule in the API only: ApprovalsService.act is an API route, so the worker never calls it.
import type { ApprovalContext, ContractClause, ContractMergedValues } from '@bos/contracts';
import { contracts, contractVersions, customers, scoped } from '@bos/db';
import { ConflictException, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import type { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { fact, hrefIfVisible } from '../../approvals/context';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { contentSha256Of } from '../contract-clauses';

/** approval_requests.document_type of a contract version; the document id is the version id. */
export const CONTRACT_VERSION_DOCUMENT_TYPE = 'contract_version';

type Outcome = 'approved' | 'returned' | 'rejected';

const conflict = (message: string) => new ConflictException({ code: 'conflict', message });

export class ContractVersionSubject implements ApprovalSubject {
  readonly documentType = CONTRACT_VERSION_DOCUMENT_TYPE;
  private readonly log = new Logger(ContractVersionSubject.name);

  constructor(
    private readonly audit: AuditService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * The version as it stands now. The contract page is linked only when the reader's `contract.read` scope reaches
   * the contract, as its own routes decide.
   */
  async context(
    q: Db,
    scope: TxScope,
    request: { documentId: string },
    viewer: Principal,
  ): Promise<ApprovalContext | null> {
    const [row] = await q
      .select({
        contractId: contracts.id,
        number: contracts.number,
        title: contracts.title,
        versionNo: contractVersions.versionNo,
        customerName: customers.legalName,
        currency: contractVersions.currency,
        amount: contractVersions.amount,
        status: contractVersions.status,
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
      .leftJoin(
        customers,
        and(
          eq(customers.tenantId, contracts.tenantId),
          eq(customers.id, contracts.customerPartyId),
        ),
      )
      .where(scoped(scope).where(contractVersions, eq(contractVersions.id, request.documentId)));
    if (row === undefined) return null;
    return {
      title: `Contract ${row.number}`,
      fields: [
        ...fact.text('title', 'Title', row.title),
        ...fact.text('version', 'Version', String(row.versionNo)),
        ...fact.text('customer', 'Customer', row.customerName),
        ...(row.amount === null || row.currency === null
          ? []
          : fact.money('amount', 'Value', row.amount, row.currency)),
        ...fact.status(row.status),
      ],
      documents: [],
      href: await hrefIfVisible(
        q,
        viewer,
        contracts,
        'contract.read',
        row.contractId,
        `/contracts/${row.contractId}`,
      ),
    };
  }

  async onDecided(tx: DbTransaction, versionId: string, outcome: Outcome): Promise<void> {
    const { scope } = await readTxContext(tx);
    const [version] = await tx
      .select()
      .from(contractVersions)
      .where(scoped(scope).where(contractVersions, eq(contractVersions.id, versionId)))
      .for('update');
    // Throwing rolls the decision back. A decided request whose version is missing or not submitted means the two
    // tables disagree, and a silent skip would leave the version's status wrong forever.
    if (version === undefined) {
      this.log.error(`contract version ${versionId} not found; refusing outcome ${outcome}`);
      throw conflict('The contract version is not waiting for a decision');
    }
    if (version.status !== 'pending_approval') {
      this.log.error(
        `contract version ${versionId} is ${version.status}, not pending_approval; refusing outcome ${outcome}`,
      );
      throw conflict('The contract version is not waiting for a decision');
    }
    const actual = contentSha256Of(
      version.clauses as ContractClause[],
      version.mergedValues as ContractMergedValues,
    );
    if (version.contentSha256 === null || !Buffer.from(version.contentSha256).equals(actual)) {
      this.log.error(
        `contract version ${versionId} no longer matches its content hash; refusing outcome ${outcome}`,
      );
      throw conflict('The contract version changed after it was submitted');
    }

    const now = this.clock();
    const updated = await tx
      .update(contractVersions)
      .set({
        status: outcome,
        ...(outcome === 'approved' ? { approvedAt: now } : {}),
        version: sql`${contractVersions.version} + 1`,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          contractVersions,
          and(eq(contractVersions.id, versionId), eq(contractVersions.status, 'pending_approval')),
        ),
      )
      .returning({ id: contractVersions.id });
    if (updated.length === 0) throw conflict('The contract version is not waiting for a decision');

    await this.audit.record(tx, {
      action: `contract_version.${outcome}`,
      entityType: 'contract_versions',
      entityId: versionId,
      before: { status: 'pending_approval' },
      after: { status: outcome },
      meta: { contractId: version.contractId, approvalRequestId: version.approvalRequestId },
    });
    // The render job picks an approved version up on its next pass (the C14 sweeper renders every non-draft version);
    // a returned version is editable again and is re-rendered after its next submit.
  }

  /** The decided notice opens the contract, not the request in the inbox (X-P10 allows `/contracts` links). */
  async link(tx: DbTransaction, versionId: string): Promise<string | undefined> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select({ contractId: contractVersions.contractId })
      .from(contractVersions)
      .where(scoped(scope).where(contractVersions, eq(contractVersions.id, versionId)));
    return row === undefined ? undefined : `/contracts/${row.contractId}`;
  }
}
