// The ContractApprovalPort (P7 unit C15): C14's submit calls open() inside its own transaction for a contract that
// needs approval, and this opens the contract_version approval request with the contract's facts.
import type { ContractClause } from '@bos/contracts';
import { contracts, contractVersions, customers, scoped } from '@bos/db';
import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { RecordEditors } from '../../../platform/sod/record-editors';
import { soleFounderOf, withoutSoleFounder } from '../../../platform/sod/sole-founder';
import { ApprovalsService } from '../../approvals/requests.service';
import type { ContractApprovalFacts, ContractApprovalPort } from '../contract-approval.port';
import { CONTRACT_VERSION_DOCUMENT_TYPE } from './contract-version.subject';

/** What an approver decides on: the contract as submitted, without clause bodies (they stay on the version row). */
export interface ContractApprovalSnapshot {
  contractNumber: string;
  title: string;
  versionNo: number;
  contractType: ContractApprovalFacts['contractType'];
  customerName: string | null;
  currency: string | null;
  amount: string | null;
  amountNpr: string | null;
  clausesEdited: boolean;
  hasApprovedQuotation: boolean;
  clauses: { key: string; title: string }[];
  contentSha256: string | null; // hex
}

@Injectable()
export class ContractApprovalService implements ContractApprovalPort {
  constructor(private readonly approvals: ApprovalsService) {}

  async open(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: {
      contractId: string;
      versionId: string;
      facts: ContractApprovalFacts;
      sodUserIds: string[];
    },
  ): Promise<{ approvalRequestId: string }> {
    const [row] = await tx
      .select({
        number: contracts.number,
        title: contracts.title,
        versionNo: contractVersions.versionNo,
        ownerUserId: contracts.ownerUserId,
        customerName: customers.legalName,
        currency: contractVersions.currency,
        amount: contractVersions.amount,
        clauses: contractVersions.clauses,
        contentSha256: contractVersions.contentSha256,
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
      .where(
        scoped(scope).where(
          contractVersions,
          and(
            eq(contractVersions.id, input.versionId),
            eq(contractVersions.contractId, input.contractId),
          ),
        ),
      );
    // C14 loaded the version in the same transaction, so a missing row is a bug (500), not a client error.
    if (row === undefined) throw new Error(`contract version ${input.versionId} not found`);

    const editors = await RecordEditors.userIds(tx, scope, 'contract_version', input.versionId);
    const preparers = [...new Set([...input.sodUserIds, ...editors])];
    // R-66/R-91: use the platform's existing sole-Founder rule. The engine rechecks it at decision time;
    // the seeded Management/Founder route itself stays unchanged (R-93).
    const sodUserIds = withoutSoleFounder(preparers, await soleFounderOf(tx, scope));
    const sodExemptedUserIds = preparers.filter((id) => !sodUserIds.includes(id));
    // amountKnown guards amountNpr: the engine throws on a null fact, and NDA, SLA and partnership have no value.
    const facts = {
      amountNpr: input.facts.amountNpr,
      amountKnown: input.facts.amountNpr !== null,
      clausesEdited: input.facts.clausesEdited,
      contractType: input.facts.contractType,
      hasApprovedQuotation: input.facts.hasApprovedQuotation,
    };
    const snapshot: ContractApprovalSnapshot = {
      contractNumber: row.number,
      title: row.title,
      versionNo: row.versionNo,
      contractType: input.facts.contractType,
      customerName: row.customerName,
      currency: row.currency,
      amount: row.amount,
      amountNpr: input.facts.amountNpr,
      clausesEdited: input.facts.clausesEdited,
      hasApprovedQuotation: input.facts.hasApprovedQuotation,
      clauses: (row.clauses as ContractClause[]).map((c) => ({ key: c.key, title: c.title })),
      // C14's submit writes contentSha256 after open() returns, so on a first submit this is null; the subject
      // re-checks the hash from the row at decision time.
      contentSha256:
        row.contentSha256 === null ? null : Buffer.from(row.contentSha256).toString('hex'),
    };
    const request = await this.approvals.submit(tx, {
      documentType: CONTRACT_VERSION_DOCUMENT_TYPE,
      documentId: input.versionId,
      documentNumber: row.number,
      title: `Contract ${row.number} version ${row.versionNo}`,
      snapshot,
      facts,
      requesterUserId: row.ownerUserId,
      ...(actor.kind === 'user' ? { submittedByUserId: actor.id } : {}),
      sodUserIds,
      sodExemptedUserIds,
    });
    if (request.status === 'blocked') {
      // The throw rolls back C14's whole submit: the version stays a draft (or returned) and the request goes too.
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message:
          'This contract cannot be submitted: nobody can approve it now. Ask an administrator to check the Contract approval route.',
      });
    }
    return { approvalRequestId: request.requestId };
  }
}
