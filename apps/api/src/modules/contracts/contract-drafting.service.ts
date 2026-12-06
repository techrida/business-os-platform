// ContractDraftingService (C14): create a contract from an accepted quotation version or from a customer and a
// contract template, edit the clauses of a draft, discard the first draft, and revise a decided version.
import type {
  ContractDto,
  CreateContractBody,
  ReviseContractBody,
  SubmitContractVersionBody,
  UpdateContractVersionBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import { ContractsCaller, CONTRACTS_CLOCK, ContractsService } from './contracts.service';

@Injectable()
export class ContractDraftingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly templates: DocumentTemplatesService,
    private readonly contracts: ContractsService,
    @Optional() @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  create(_body: CreateContractBody, _idempotencyKey: string): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  update(
    _contractId: string,
    _versionId: string,
    _body: UpdateContractVersionBody,
    _idempotencyKey: string,
  ): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  discard(
    _contractId: string,
    _versionId: string,
    _body: SubmitContractVersionBody,
    _idempotencyKey: string,
  ): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  revise(
    _contractId: string,
    _body: ReviseContractBody,
    _idempotencyKey: string,
  ): Promise<ContractDto> {
    throw new Error('not implemented');
  }
}
