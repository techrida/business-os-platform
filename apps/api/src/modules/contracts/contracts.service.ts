// ContractsService (C14): the contract reads (list, detail), terminate, and the plain read other units use to link a
// contract (getForLink). Every read is in the caller's entity under scopeWhereFor('contract.read'), so another
// entity's contract, or another owner's under `own` scope, is a 404 rather than a 403 that would confirm it exists.
import type {
  ContractDto,
  ContractListItem,
  ContractStatus,
  ContractType,
  ListContractsQuery,
  Permission,
  TerminateContractBody,
} from '@bos/contracts';
import { type contracts, type contractVersions } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { principal, type Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { requestTx, type Actor, type TxScope } from '../../platform/db/tx';

/** The numbering series of contracts: CON-2083/84-00001. */
export const CONTRACT_SERIES = 'CON';

export const CONTRACTS_CLOCK = Symbol('CONTRACTS_CLOCK');

export type ContractRow = typeof contracts.$inferSelect;
export type ContractVersionRow = typeof contractVersions.$inferSelect;

/** What another unit needs to link a contract to its own record. */
export interface ContractLinkView {
  id: string;
  number: string;
  status: ContractStatus;
  contractType: ContractType;
  customerPartyId: string;
  salesOrderId: string | null;
  projectId: string | null;
  signedCopyDocumentId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface ContractsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

/** Who is calling the contract routes, read from the request store (a class so tests can switch the caller). */
@Injectable()
export class ContractsCaller {
  current(): ContractsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

@Injectable()
export class ContractsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
    @Optional() @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  list(_query: ListContractsQuery): Promise<{ rows: ContractListItem[]; total: number }> {
    throw new Error('not implemented');
  }

  detail(_contractId: string): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  detailInTx(_tx: DbTransaction, _principal: Principal, _contractId: string): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  loadForWrite(
    _tx: DbTransaction,
    _principal: Principal,
    _contractId: string,
    _versionId: string | null,
    _action: Permission,
  ): Promise<{ contract: ContractRow; version: ContractVersionRow | null }> {
    throw new Error('not implemented');
  }

  terminate(
    _contractId: string,
    _body: TerminateContractBody,
    _idempotencyKey: string,
  ): Promise<ContractDto> {
    throw new Error('not implemented');
  }

  getForLink(
    _tx: DbTransaction,
    _scope: TxScope,
    _contractId: string,
  ): Promise<ContractLinkView | null> {
    throw new Error('not implemented');
  }
}
