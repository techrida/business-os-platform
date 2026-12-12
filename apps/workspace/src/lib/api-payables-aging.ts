import 'server-only';

import {
  PayablesAgingDtoSchema,
  PayablesDueRowDtoSchema,
  type Currency,
  type PayablesAgingDto,
  type PayablesAgingQuery,
  type PayablesDueRowDto,
  VendorStatementDtoSchema,
  type VendorStatementDto,
} from '@bos/contracts';

import { call, callList, seg } from './api-call';
import { listQuery } from './api-procurement';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the payables aging routes (P7 unit F12, names/finance/api.md 5.10). The
 * API scopes every read to the acting entity and to what the caller holds; nothing here widens that. Money arrives
 * as strings the server computed: nothing in the workspace adds or converts it.
 */

const AGING = '/v1/payables/aging';
const DUE = '/v1/payables/due';

/** The aging per vendor and currency as of a day; `export: '1'` makes the API write the export audit row. */
export function getPayablesAging(
  session: Session,
  query: PayablesAgingQuery,
): Promise<PayablesAgingDto> {
  return call(session, listQuery(AGING, query), PayablesAgingDtoSchema);
}

/** One page of approved bills with a balance left, with the total of every match from `X-Total-Count`. */
export function listPayablesDue(
  session: Session,
  query: {
    dueFrom?: string;
    dueTo?: string;
    currency?: Currency;
    vendorId?: string;
    projectId?: string;
    limit: number;
    offset: number;
  },
): Promise<{ items: PayablesDueRowDto[]; total: number }> {
  return callList(session, listQuery(DUE, query), PayablesDueRowDtoSchema);
}

/** One statement per currency, oldest first; `export: '1'` makes the API write the export audit row. */
export function getVendorStatement(
  session: Session,
  vendorId: string,
  query: { from: string; to: string; export?: '1' },
): Promise<VendorStatementDto[]> {
  return call(
    session,
    listQuery(`/v1/payables/vendors/${seg(vendorId)}/statement`, query),
    VendorStatementDtoSchema.array(),
  );
}
