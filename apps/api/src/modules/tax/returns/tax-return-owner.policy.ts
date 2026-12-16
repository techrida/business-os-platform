import type { Permission, TaxReturnStatus } from '@bos/contracts';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { ResourceRef } from '../../../platform/authz/can';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { TAX_PAYMENT_OWNER_TYPE } from './tax-authority-payee.handler';

export const TAX_RETURN_OWNER_TYPE = 'tax_return';
export type TaxReturnHeadLoader = (
  scope: TxScope,
  taxReturnId: string,
  tx?: DbTransaction,
) => Promise<{ status: TaxReturnStatus; tenantId: string; organizationId: string } | undefined>;

export class TaxReturnDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = TAX_RETURN_OWNER_TYPE;
  readonly uploadPermission: Permission = 'tax.return.file';
  readonly readPermission: Permission = 'tax.register.read';
  constructor(private readonly load: TaxReturnHeadLoader) {}
  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }
  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }
  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}
export class TaxPaymentDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = TAX_PAYMENT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'tax.return.file';
  readonly readPermission: Permission = 'tax.register.read';
  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }
  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}
export function drizzleTaxReturnHeadLoader(_db: Db): TaxReturnHeadLoader {
  throw new Error('not implemented');
}
