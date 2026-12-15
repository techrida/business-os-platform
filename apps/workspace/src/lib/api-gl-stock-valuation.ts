import 'server-only';

import {
  StartStockValuationBodySchema,
  StockValuationDtoSchema,
  type StartStockValuationBody,
  type StockValuationDto,
} from '@bos/contracts';

import { call, jsonInit } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl/stock-valuation';

export function getStockValuation(session: Session): Promise<StockValuationDto> {
  return call(session, ROOT, StockValuationDtoSchema);
}

export function startStockValuation(
  session: Session,
  body: StartStockValuationBody,
  idempotencyKey: string,
): Promise<StockValuationDto> {
  const parsed = StartStockValuationBodySchema.parse(body);
  return call(
    session,
    `${ROOT}/start`,
    StockValuationDtoSchema,
    jsonInit('POST', parsed, idempotencyKey),
  );
}
