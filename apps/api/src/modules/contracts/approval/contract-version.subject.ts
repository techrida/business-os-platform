import type { ApprovalContext } from '@bos/contracts';
import { ConflictException, Logger } from '@nestjs/common';

import type { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';

/** approval_requests.document_type of a contract version; the document id is the version id. */
export const CONTRACT_VERSION_DOCUMENT_TYPE = 'contract_version';

type Outcome = 'approved' | 'returned' | 'rejected';

export class ContractVersionSubject implements ApprovalSubject {
  readonly documentType = CONTRACT_VERSION_DOCUMENT_TYPE;
  private readonly log = new Logger(ContractVersionSubject.name);
  constructor(
    private readonly audit: AuditService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  context(
    _q: Db,
    _scope: TxScope,
    _request: { documentId: string },
    _viewer: Principal,
  ): Promise<ApprovalContext | null> {
    throw new Error('not implemented');
  }

  onDecided(_tx: DbTransaction, _versionId: string, _outcome: Outcome): Promise<void> {
    void this.log;
    void this.audit;
    void this.clock;
    void ConflictException;
    throw new Error('not implemented');
  }

  link(_tx: DbTransaction, _versionId: string): Promise<string | undefined> {
    throw new Error('not implemented');
  }
}
