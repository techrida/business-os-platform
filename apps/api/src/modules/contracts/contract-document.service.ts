// ContractDocumentService (C14): a staff member downloads the rendered PDF of a contract version, or puts a given-up
// render back in the queue. Copied from QuotationDocumentService with the contract's codes.
import type { ContractPdfRetryDto, SignedLinkDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ContractsCaller } from './contracts.service';

@Injectable()
export class ContractDocumentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
  ) {}

  link(_contractId: string, _versionId: string): Promise<SignedLinkDto> {
    throw new Error('not implemented');
  }

  retry(_contractId: string, _versionId: string): Promise<ContractPdfRetryDto> {
    throw new Error('not implemented');
  }
}
