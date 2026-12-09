// ContractSubmitService (C14): submit a draft or returned version. A version generated unchanged from an accepted
// quotation is approved at once (Lead default 10); any other opens an approval through ContractApprovalPort, which C15
// binds. Until then such a submit answers 409 contract_route_missing and writes nothing (CH-34). The content hash is
// stored at submit; from then on contract_versions_guard keeps the content frozen. The render job picks the version
// up on its next pass (no nudge, section 15 choice 7).
import type {
  ContractClause,
  ContractDto,
  ContractMergedValues,
  SubmitContractVersionBody,
} from '@bos/contracts';
import { contractVersions, quotationVersions } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { withTx } from '../../platform/db/tx';
import { CONTRACT_APPROVAL, type ContractApprovalPort } from './contract-approval.port';
import { contentSha256Of } from './contract-clauses';
import { routeMissing, staleVersion, versionNotEditable } from './contracts.errors';
import {
  assertStaff,
  ContractsCaller,
  CONTRACTS_CLOCK,
  ContractsService,
  EDITABLE_VERSION_STATUSES,
} from './contracts.service';

@Injectable()
export class ContractSubmitService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
    private readonly contracts: ContractsService,
    @Optional()
    @Inject(CONTRACT_APPROVAL)
    private readonly approval: ContractApprovalPort | null = null,
    @Optional()
    @Inject(CONTRACTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async submit(
    contractId: string,
    versionId: string,
    body: SubmitContractVersionBody,
    idempotencyKey: string,
  ): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'contract.submit',
          key: idempotencyKey,
          body: { contractId, versionId, ...body },
        },
        async () => {
          const now = this.clock();
          const { contract, version } = await this.contracts.loadForWrite(
            tx,
            p,
            contractId,
            versionId,
            'contract.submit',
          );
          if (
            version === null ||
            !EDITABLE_VERSION_STATUSES.has(version.status) ||
            contract.currentVersionId !== version.id
          ) {
            throw versionNotEditable();
          }
          if (version.version !== body.expectedVersion) throw staleVersion();

          let hasApprovedQuotation = false;
          if (version.quotationVersionId !== null) {
            const [qv] = await tx
              .select({ status: quotationVersions.status })
              .from(quotationVersions)
              .where(
                and(
                  eq(quotationVersions.tenantId, version.tenantId),
                  eq(quotationVersions.organizationId, version.organizationId),
                  eq(quotationVersions.id, version.quotationVersionId),
                ),
              )
              .limit(1);
            hasApprovedQuotation = qv?.status === 'accepted';
          }
          const needsApproval = version.clausesEdited || !hasApprovedQuotation;
          // Checked before any write: an unbound port leaves the version a draft.
          if (needsApproval && this.approval === null) throw routeMissing();
          const contentSha256 = contentSha256Of(
            version.clauses as ContractClause[],
            version.mergedValues as ContractMergedValues,
          );

          let approvalRequestId: string | null = null;
          if (needsApproval && this.approval !== null) {
            ({ approvalRequestId } = await this.approval.open(tx, scope, actor, {
              contractId: contract.id,
              versionId: version.id,
              facts: {
                amountNpr: version.amountNpr,
                clausesEdited: version.clausesEdited,
                contractType: contract.contractType,
                hasApprovedQuotation,
              },
              sodUserIds: [
                ...new Set([contract.ownerUserId, contract.createdBy, version.createdBy, p.userId]),
              ],
            }));
            await updateVersioned(tx, contractVersions, version.id, body.expectedVersion, {
              status: 'pending_approval',
              approvalRequestId,
              contentSha256,
              submittedAt: now,
              renderState: 'none',
              renderAttempts: 0,
              updatedAt: now,
            });
          } else {
            await updateVersioned(tx, contractVersions, version.id, body.expectedVersion, {
              status: 'approved',
              contentSha256,
              submittedAt: now,
              approvedAt: now,
              renderState: 'none',
              renderAttempts: 0,
              updatedAt: now,
            });
          }
          await this.audit.record(tx, {
            action: 'contract_version.submitted',
            entityType: 'contract_versions',
            entityId: version.id,
            meta: { needsApproval, approvalRequestId },
          });
          return {
            status: 200,
            response: await this.contracts.detailInTx(tx, p, contract.id),
          };
        },
      ),
    );
    return done.response;
  }
}
