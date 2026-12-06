import 'server-only';

import { RfqComparisonViewSchema, type RfqComparisonView } from '@bos/contracts';

import { call, seg } from './api-procurement';
import type { Session } from './session';

/** `GET /v1/procurement/rfqs/:id/comparison`: the line comparison, every figure the server's. */
export function getRfqComparison(session: Session, rfqId: string): Promise<RfqComparisonView> {
  return call(session, `/v1/procurement/rfqs/${seg(rfqId)}/comparison`, RfqComparisonViewSchema);
}
