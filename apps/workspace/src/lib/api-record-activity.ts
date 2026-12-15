import 'server-only';

import { RecordActivityRowSchema, type RecordActivityRow } from '@bos/contracts';
import { z } from 'zod';

import { call, seg } from './api-call';
import type { Session } from './session';

export function getPurchaseRequestActivity(
  session: Session,
  id: string,
): Promise<RecordActivityRow[]> {
  return call(
    session,
    `/v1/procurement/purchase-requests/${seg(id)}/activity`,
    z.array(RecordActivityRowSchema),
  );
}

export function getPurchaseOrderActivity(
  session: Session,
  id: string,
): Promise<RecordActivityRow[]> {
  return call(
    session,
    `/v1/procurement/purchase-orders/${seg(id)}/activity`,
    z.array(RecordActivityRowSchema),
  );
}
