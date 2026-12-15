import 'server-only';

import {
  CorrectFxRateBodySchema,
  FxRateCorrectionDtoSchema,
  FxRevaluationRunDetailDtoSchema,
  FxRevaluationRunDtoSchema,
  VersionBodySchema,
  type CorrectFxRateBody,
  type FxRateCorrectionDto,
  type FxRateCorrectionListQuery,
  type FxRevaluationRunDto,
  type FxRevaluationListQuery,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/fx';

export function listFxRateCorrections(
  session: Session,
  query: FxRateCorrectionListQuery,
): Promise<{ items: FxRateCorrectionDto[]; total: number }> {
  return callList(session, listQuery(`${ROOT}/rate-corrections`, query), FxRateCorrectionDtoSchema);
}

export function correctFxRate(
  session: Session,
  fxRateId: string,
  body: CorrectFxRateBody,
  key: string,
): Promise<FxRateCorrectionDto> {
  return call(
    session,
    `/v1/admin/fx-rates/${seg(fxRateId)}/correct`,
    FxRateCorrectionDtoSchema,
    jsonInit('POST', CorrectFxRateBodySchema.parse(body), key),
  );
}

export function listFxRevaluations(
  session: Session,
  query: FxRevaluationListQuery,
): Promise<{ items: FxRevaluationRunDto[]; total: number }> {
  return callList(session, listQuery(`${ROOT}/revaluations`, query), FxRevaluationRunDtoSchema);
}

export function getFxRevaluation(session: Session, id: string) {
  return call(session, `${ROOT}/revaluations/${seg(id)}`, FxRevaluationRunDetailDtoSchema);
}

export function createFxRevaluation(session: Session, fiscalPeriodId: string, key: string) {
  return call(
    session,
    `${ROOT}/revaluations`,
    FxRevaluationRunDetailDtoSchema,
    jsonInit('POST', { fiscalPeriodId }, key),
  );
}

export function submitFxRevaluation(
  session: Session,
  id: string,
  expectedVersion: number,
  key: string,
) {
  return call(
    session,
    `${ROOT}/revaluations/${seg(id)}/submit`,
    FxRevaluationRunDetailDtoSchema,
    jsonInit('POST', VersionBodySchema.parse({ expectedVersion }), key),
  );
}
