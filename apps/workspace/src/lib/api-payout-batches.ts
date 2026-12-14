import 'server-only';

import {
  PayoutBatchDetailDtoSchema,
  PayoutBatchDtoSchema,
  PayoutBatchStatusSchema,
  type CancelPayoutBatchBody,
  type ConfirmPayoutBatchBody,
  type CreatePayoutBatchBody,
  type ExportPayoutBatchBody,
  type PayoutBatchDetailDto,
  type PayoutBatchDto,
  type PayoutBatchStatus,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

export type PayoutBatch = PayoutBatchDto;
export type PayoutBatchDetail = PayoutBatchDetailDto;

const BATCHES = '/v1/payout-batches';

export function listPayoutBatches(
  session: Session,
  query: {
    status?: PayoutBatchStatus;
    fromBankAccountId?: string;
    limit?: number;
    offset?: number;
  },
): Promise<{ items: PayoutBatch[]; total: number }> {
  return callList(
    session,
    listQuery(BATCHES, {
      status: query.status === undefined ? undefined : PayoutBatchStatusSchema.parse(query.status),
      fromBankAccountId: query.fromBankAccountId,
      limit: query.limit,
      offset: query.offset,
    }),
    PayoutBatchDtoSchema,
  );
}

export function getPayoutBatch(session: Session, id: string): Promise<PayoutBatchDetail> {
  return call(session, `${BATCHES}/${seg(id)}`, PayoutBatchDetailDtoSchema);
}

export function createPayoutBatch(
  session: Session,
  body: CreatePayoutBatchBody,
  key: string,
): Promise<PayoutBatchDetail> {
  return call(session, BATCHES, PayoutBatchDetailDtoSchema, jsonInit('POST', body, key));
}

export function exportPayoutBatch(
  session: Session,
  id: string,
  body: ExportPayoutBatchBody,
  key: string,
): Promise<PayoutBatchDetail> {
  return command(session, id, 'export', body, key);
}

export function confirmPayoutBatch(
  session: Session,
  id: string,
  body: ConfirmPayoutBatchBody,
  key: string,
): Promise<PayoutBatchDetail> {
  return command(session, id, 'confirm', body, key);
}

export function cancelPayoutBatch(
  session: Session,
  id: string,
  body: CancelPayoutBatchBody,
  key: string,
): Promise<PayoutBatchDetail> {
  return command(session, id, 'cancel', body, key);
}

function command(
  session: Session,
  id: string,
  verb: 'export' | 'confirm' | 'cancel',
  body: unknown,
  key: string,
): Promise<PayoutBatchDetail> {
  return call(
    session,
    `${BATCHES}/${seg(id)}/${verb}`,
    PayoutBatchDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}
