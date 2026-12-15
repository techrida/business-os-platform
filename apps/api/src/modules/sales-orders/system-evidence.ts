import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';

/** The signed copy of a contract made from this accepted quotation version, if any. */
export interface SignedContractOfVersion {
  contractId: string;
  documentId: string;
}

export function signedContractOfVersion(
  tx: DbTransaction,
  scope: TxScope,
  quotationVersionId: string,
  lock: boolean,
): Promise<SignedContractOfVersion | null> {
  void tx;
  void scope;
  void quotationVersionId;
  void lock;
  return Promise.reject(new Error('not implemented'));
}

export function fileSystemContractEvidence(
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  input: { salesOrderId: string; documentId: string; contractId: string; requestId: string | null },
): Promise<{ created: boolean }> {
  void tx;
  void scope;
  void actor;
  void input;
  return Promise.reject(new Error('not implemented'));
}
