import type {
  PayablesDueRowDto,
  VendorStatementLineKind,
  PayablesAgingQuery,
} from '@bos/contracts';
import { CURRENCIES } from '@bos/contracts/constants';
import { z } from 'zod';

import { isGuid } from '@/components/p2/customers/format';

import { isZeroAmount } from '../../receivables/_lib/aging';
import { MAX_REQUEST_ITEMS } from '../payment-requests/model';

export const STATEMENT_KIND_LABEL: Record<VendorStatementLineKind, string> = {
  bill: 'Bill',
  credit_note: 'Credit note',
  debit_note: 'Debit note',
  payment: 'Payment',
  advance: 'Advance',
  allocation: 'Allocation',
};

export function selectionProblem(rows: readonly PayablesDueRowDto[]): string | null {
  if (rows.length === 0) return 'Choose at least one bill.';
  if (rows.length > MAX_REQUEST_ITEMS) return 'Choose at most 200 bills.';
  if (rows.some((r) => r.vendor.id !== rows[0]!.vendor.id || r.currency !== rows[0]!.currency))
    return 'Choose bills of one vendor in one currency.';
  if (rows.some((r) => r.onHold))
    return 'This vendor needs an active account in this entity and a verified bank account before its bills can be requested.';
  if (rows.some((r) => isZeroAmount(r.payable))) return 'A chosen bill is already fully requested.';
  return null;
}
export function defaultStatementPeriod(today: string): { from: string; to: string } {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 90);
  return { from: date.toISOString().slice(0, 10), to: today };
}
export const isReportDate = (value: unknown): value is string =>
  typeof value === 'string' && z.iso.date().safeParse(value).success;

/** Pages and exports keep the same valid, single-value report filters. */
export function agingFilters(
  params: Record<string, string | string[] | undefined>,
): PayablesAgingQuery {
  const filters: PayablesAgingQuery = {};
  if (isReportDate(params.asOf)) filters.asOf = params.asOf;
  if (CURRENCIES.some((c) => c === params.currency))
    filters.currency = params.currency as PayablesAgingQuery['currency'];
  if (typeof params.vendorId === 'string' && isGuid(params.vendorId))
    filters.vendorId = params.vendorId;
  if (typeof params.projectId === 'string' && isGuid(params.projectId))
    filters.projectId = params.projectId;
  return filters;
}
