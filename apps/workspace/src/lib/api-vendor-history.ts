import 'server-only';

import {
  VendorHistoryRowSchema,
  RecordActivityRowSchema,
  type VendorHistoryRow,
  type RecordActivityRow,
} from '@bos/contracts';
import { z } from 'zod';

import { call, listQuery, seg } from './api-call';
import type { Session } from './session';

export function listVendorHistory(
  session: Session,
  vendorId: string,
  page: number,
): Promise<VendorHistoryRow[]> {
  return call(
    session,
    listQuery(`/v1/vendors/${seg(vendorId)}/history`, { page }),
    z.array(VendorHistoryRowSchema),
  );
}

export function listVendorActivity(
  session: Session,
  vendorId: string,
): Promise<RecordActivityRow[]> {
  return call(session, `/v1/vendors/${seg(vendorId)}/activity`, z.array(RecordActivityRowSchema));
}
