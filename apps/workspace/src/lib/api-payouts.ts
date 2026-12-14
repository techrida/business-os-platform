import 'server-only';

import {
  PayoutDetailDtoSchema,
  PayoutDtoSchema,
  PayoutStatusSchema,
  AdvanceOrderOptionDtoSchema,
  VendorAdvanceDtoSchema,
  type AdvanceOrderOptionDto,
  type ApplyVendorAdvanceBody,
  type ConfirmPayoutBody,
  type PayoutDetailDto,
  type PayoutDto,
  type PayoutStatus,
  type RecordPayoutBody,
  type RejectPayoutBody,
  type ReversePayoutBody,
  type WithdrawPayoutBody,
  type VendorAdvanceDto,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the payouts routes (`/v1/payouts`): payments the company made to a vendor.
 * Server-only: every call carries the user's access token. Money stays the server's strings. Every POST takes the
 * Idempotency-Key as a required argument (the API answers 400 without one). The screens never edit a recorded
 * payout, so there is no update or add-proof call here.
 */

export type Payout = PayoutDto;
export type PayoutDetail = PayoutDetailDto;

const PAYOUTS = '/v1/payouts';
const VENDOR_ADVANCES = '/v1/payables/vendor-advances';

/** One page of `GET /v1/payouts`, plus the total of all matches from `X-Total-Count`. The API scopes the rows. */
export function listPayouts(
  session: Session,
  query: {
    status?: readonly PayoutStatus[];
    paymentRequestId?: string;
    q?: string;
    limit?: number;
    offset?: number;
  },
): Promise<{ items: Payout[]; total: number }> {
  const path = listQuery(PAYOUTS, {
    status: query.status?.map((s) => PayoutStatusSchema.parse(s)),
    paymentRequestId: query.paymentRequestId,
    q: query.q,
    limit: query.limit,
    offset: query.offset,
  });
  return callList(session, path, PayoutDtoSchema);
}

export function getPayout(session: Session, id: string): Promise<PayoutDetail> {
  return call(session, `${PAYOUTS}/${seg(id)}`, PayoutDetailDtoSchema);
}

export function recordPayout(
  session: Session,
  body: RecordPayoutBody,
  key: string,
): Promise<PayoutDetail> {
  return call(session, PAYOUTS, PayoutDetailDtoSchema, jsonInit('POST', body, key));
}

export function confirmPayout(
  session: Session,
  id: string,
  body: ConfirmPayoutBody,
  key: string,
): Promise<PayoutDetail> {
  return command(session, id, 'confirm', body, key);
}

export function rejectPayout(
  session: Session,
  id: string,
  body: RejectPayoutBody,
  key: string,
): Promise<PayoutDetail> {
  return command(session, id, 'reject', body, key);
}

export function withdrawPayout(
  session: Session,
  id: string,
  body: WithdrawPayoutBody,
  key: string,
): Promise<PayoutDetail> {
  return command(session, id, 'withdraw', body, key);
}

export function reversePayout(
  session: Session,
  id: string,
  body: ReversePayoutBody,
  key: string,
): Promise<PayoutDetail> {
  return command(session, id, 'reverse', body, key);
}

export function listVendorAdvances(
  session: Session,
  query: { vendorId?: string; openOnly?: 'true' | 'false'; limit?: number; offset?: number },
): Promise<{ items: VendorAdvanceDto[]; total: number }> {
  return callList(
    session,
    listQuery(VENDOR_ADVANCES, query),
    VendorAdvanceDtoSchema,
  );
}

export function listAdvanceOrders(session: Session): Promise<AdvanceOrderOptionDto[]> {
  return call(session, `${VENDOR_ADVANCES}/orders`, z.array(AdvanceOrderOptionDtoSchema));
}

export function applyVendorAdvance(
  session: Session,
  advanceItemId: string,
  body: ApplyVendorAdvanceBody,
  key: string,
): Promise<VendorAdvanceDto> {
  return call(
    session,
    `${VENDOR_ADVANCES}/${seg(advanceItemId)}/apply`,
    VendorAdvanceDtoSchema,
    jsonInit('POST', body, key),
  );
}

function command(
  session: Session,
  id: string,
  verb: 'confirm' | 'reject' | 'withdraw' | 'reverse',
  body: unknown,
  key: string,
): Promise<PayoutDetail> {
  return call(
    session,
    `${PAYOUTS}/${seg(id)}/${verb}`,
    PayoutDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}
