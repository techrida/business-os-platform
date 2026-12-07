import 'server-only';

import {
  ContractDtoSchema,
  ContractListItemSchema,
  type ContractDto,
  type ContractListItem,
  type ContractStatus,
  type ContractType,
  type CreateContractBody,
  type ReviseContractBody,
  type SubmitContractVersionBody,
  type TerminateContractBody,
  type UpdateContractVersionBody,
} from '@bos/contracts';

import { call, callList, jsonInit, seg } from './api-call';
import { listQuery } from './api-procurement';
import type { Session } from './session';

// Contracts (C14's API). Every call carries the staff session; the API decides what the caller may see and do.

const CONTRACTS = '/v1/contracts';

export interface ContractListFilter {
  q?: string | undefined;
  type?: ContractType | undefined;
  status?: ContractStatus | undefined;
  view: 'all' | 'awaiting_signature';
  limit: number;
  offset: number;
}

/** One page of `GET /v1/contracts` plus the total of all matches from `X-Total-Count`. */
export function listContracts(
  session: Session,
  filter: ContractListFilter,
): Promise<{ items: ContractListItem[]; total: number }> {
  return callList(
    session,
    listQuery(CONTRACTS, {
      q: filter.q,
      type: filter.type,
      status: filter.status,
      view: filter.view,
      limit: filter.limit,
      offset: filter.offset,
    }),
    ContractListItemSchema,
  );
}

export function getContract(session: Session, id: string): Promise<ContractDto> {
  return call(session, `${CONTRACTS}/${seg(id)}`, ContractDtoSchema);
}

export function createContract(
  session: Session,
  body: CreateContractBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(session, CONTRACTS, ContractDtoSchema, jsonInit('POST', body, idempotencyKey));
}

export function updateContractVersion(
  session: Session,
  id: string,
  versionId: string,
  body: UpdateContractVersionBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(
    session,
    `${CONTRACTS}/${seg(id)}/versions/${seg(versionId)}`,
    ContractDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

export function submitContractVersion(
  session: Session,
  id: string,
  versionId: string,
  body: SubmitContractVersionBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(
    session,
    `${CONTRACTS}/${seg(id)}/versions/${seg(versionId)}/submit`,
    ContractDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function discardContractVersion(
  session: Session,
  id: string,
  versionId: string,
  body: SubmitContractVersionBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(
    session,
    `${CONTRACTS}/${seg(id)}/versions/${seg(versionId)}/discard`,
    ContractDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function reviseContract(
  session: Session,
  id: string,
  body: ReviseContractBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(
    session,
    `${CONTRACTS}/${seg(id)}/revise`,
    ContractDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function terminateContract(
  session: Session,
  id: string,
  body: TerminateContractBody,
  idempotencyKey: string,
): Promise<ContractDto> {
  return call(
    session,
    `${CONTRACTS}/${seg(id)}/terminate`,
    ContractDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
