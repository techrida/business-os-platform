import 'server-only';

import {
  PayablesAgingDtoSchema,
  PayablesDueRowDtoSchema,
  VendorStatementDtoSchema,
  type PayablesAgingDto,
  type PayablesAgingQuery,
  type PayablesDueQuery,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementQuery,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, seg } from './api-call';
import { listQuery } from './api-procurement';
import type { Session } from './session';

export function getPayablesAging(
  session: Session,
  query: PayablesAgingQuery,
): Promise<PayablesAgingDto> {
  return call(session, listQuery('/v1/payables/aging', query), PayablesAgingDtoSchema);
}
export function listPayablesDue(
  session: Session,
  query: PayablesDueQuery,
): Promise<{ items: PayablesDueRowDto[]; total: number }> {
  return callList(session, listQuery('/v1/payables/due', query), PayablesDueRowDtoSchema);
}
export function getVendorStatement(
  session: Session,
  vendorId: string,
  query: VendorStatementQuery,
): Promise<VendorStatementDto[]> {
  return call(
    session,
    listQuery(`/v1/payables/vendors/${seg(vendorId)}/statement`, query),
    z.array(VendorStatementDtoSchema),
  );
}
