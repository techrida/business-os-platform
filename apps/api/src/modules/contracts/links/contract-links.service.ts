import { Injectable } from '@nestjs/common';

import { type Actor, type TxScope } from '../../../platform/db/tx';
import { type DbTransaction } from '../../../platform/db/db.module';
import { AuditService } from '../../../platform/audit/audit.service';
import { type ContractSignedHook } from '../esign/esign.adapter';

@Injectable()
export class ContractLinksService implements ContractSignedHook {
  constructor(private readonly audit: AuditService) {
    void this.audit;
  }

  onVersionSigned(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: {
      contractId: string;
      versionId: string;
      documentId: string;
      signedVia: 'in_app' | 'upload';
      requestId: string | null;
    },
  ): Promise<{ evidenceFiled: boolean }> {
    void tx;
    void scope;
    void actor;
    void input;
    return Promise.reject(new Error('not implemented'));
  }

  executedCopyFor(
    tx: DbTransaction,
    scope: TxScope,
    salesOrderId: string,
  ): Promise<{
    contractId: string;
    contractNumber: string;
    documentId: string;
    sha256Hex: string;
  } | null> {
    void tx;
    void scope;
    void salesOrderId;
    return Promise.reject(new Error('not implemented'));
  }
}

/** The live contract linked to a sales order (set when its version was signed), or null. */
export function orderContractOf(
  tx: DbTransaction,
  scope: TxScope,
  salesOrderId: string,
): Promise<{ id: string; number: string } | null> {
  void tx;
  void scope;
  void salesOrderId;
  return Promise.reject(new Error('not implemented'));
}

/** Sets contracts.project_id once. */
export function linkProjectToContract(
  tx: DbTransaction,
  scope: TxScope,
  contractId: string,
  projectId: string,
): Promise<void> {
  void tx;
  void scope;
  void contractId;
  void projectId;
  return Promise.reject(new Error('not implemented'));
}

/** The contract of this quotation version the caller must sign now, or null (portal quotation page). */
export function contractToSignFor(
  tx: DbTransaction,
  scope: TxScope,
  input: { quotationVersionId: string; partyId: string; userId: string },
): Promise<{ id: string; number: string } | null> {
  void tx;
  void scope;
  void input;
  return Promise.reject(new Error('not implemented'));
}
