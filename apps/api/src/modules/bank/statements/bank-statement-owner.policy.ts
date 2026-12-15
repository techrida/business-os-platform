// Document owner policy of bank statement files (P7 unit F18): the owner id is the bank account id.
import { BANK_STATEMENT_MAX_BYTES, type Permission } from '@bos/contracts';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { BANK_STATEMENT_OWNER_TYPE } from './bank-statement.constants';

export interface BankAccountHead {
  tenantId: string;
  organizationId: string;
  status: string;
  isPayrollAccount: boolean;
}

export type BankAccountHeadLoader = (
  scope: TxScope,
  bankAccountId: string,
  tx?: DbTransaction,
) => Promise<BankAccountHead | undefined>;

export class BankStatementDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = BANK_STATEMENT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'bank.statement.import';
  readonly readPermission: Permission = 'bank.read';
  readonly allowedMime = ['text/csv'] as const;
  readonly maxBytes = BANK_STATEMENT_MAX_BYTES;

  constructor(_load: BankAccountHeadLoader) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}

export function drizzleBankAccountHeadLoader(_db: Db): BankAccountHeadLoader {
  throw new Error('not implemented');
}
