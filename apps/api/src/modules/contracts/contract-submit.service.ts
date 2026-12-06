// ContractSubmitService (C14): submit a draft or returned version. A version generated unchanged from an accepted
// quotation is approved at once (Lead default 10); any other opens an approval through ContractApprovalPort, which C15
// binds. Until then such a submit answers 409 contract_route_missing and writes nothing (CH-34).
import type { ContractDto, SubmitContractVersionBody } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { CONTRACT_APPROVAL, type ContractApprovalPort } from './contract-approval.port';
import { ContractsCaller, CONTRACTS_CLOCK, ContractsService } from './contracts.service';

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
    @Optional() @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  submit(
    _contractId: string,
    _versionId: string,
    _body: SubmitContractVersionBody,
    _idempotencyKey: string,
  ): Promise<ContractDto> {
    throw new Error('not implemented');
  }
}
