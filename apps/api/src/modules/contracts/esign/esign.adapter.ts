import type {
  ContractSignatureEventKind,
  ContractSignerParty,
  SignatureRequestDto,
} from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';

export interface CreateSignatureRequestInput {
  contractVersionId: string;
  /** The 32 raw bytes of `contract_versions.rendered_sha256`. */
  documentSha256: Buffer;
  expiresAt: Date;
  /** Signer order; `seq` is the one-based index. */
  signers: readonly {
    party: ContractSignerParty;
    userId: string;
    name: string;
    email: string;
    title: string | null;
  }[];
}

export interface SignatureEventInput {
  requestId: string;
  signerId: string | null;
  kind: ContractSignatureEventKind;
  actor: Pick<Actor, 'kind' | 'id' | 'ip'>;
  at: Date;
  /** Never a code, a code hash or a token. */
  payload?: Record<string, string | number | boolean | null>;
}

export interface ESignAdapter {
  key: 'in_app';
  createRequest(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: CreateSignatureRequestInput,
  ): Promise<{ requestId: string }>;
  recordEvent(tx: DbTransaction, scope: TxScope, input: SignatureEventInput): Promise<void>;
  status(tx: DbTransaction, scope: TxScope, requestId: string): Promise<SignatureRequestDto>;
  completedCopy(
    tx: DbTransaction,
    scope: TxScope,
    requestId: string,
  ): Promise<{ documentId: string; sha256Hex: string } | null>;
  void(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    requestId: string,
    reason: string,
  ): Promise<void>;
}

/**
 * Called once a signed version has its signed file, in the same transaction that stores
 * `signed_copy_document_id`. C17 binds it in the API and worker modules.
 */
export const CONTRACT_SIGNED_HOOK = Symbol('CONTRACT_SIGNED_HOOK');
export interface ContractSignedHook {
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
  ): Promise<{ evidenceFiled: boolean }>;
}
