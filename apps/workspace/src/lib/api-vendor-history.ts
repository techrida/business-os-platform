import 'server-only';

import {
  VendorHistoryRowSchema,
  RecordActivityRowSchema,
  type VendorHistoryRow,
  type RecordActivityRow,
} from '@bos/contracts';
import { z } from 'zod';

import { call, seg } from './api-call';
import type { Session } from './session';

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(name, String(value));
  }
  const text = query.toString();
  return text === '' ? path : `${path}?${text}`;
}

export function listVendorHistory(
  session: Session,
  vendorId: string,
  page: number,
): Promise<VendorHistoryRow[]> {
  return call(
    session,
    withQuery(`/v1/vendors/${seg(vendorId)}/history`, { page }),
    z.array(VendorHistoryRowSchema),
  );
}

export function listVendorActivity(
  session: Session,
  vendorId: string,
): Promise<RecordActivityRow[]> {
  return call(session, `/v1/vendors/${seg(vendorId)}/activity`, z.array(RecordActivityRowSchema));
}
