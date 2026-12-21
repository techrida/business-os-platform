import 'server-only';

import {
  AssetDepreciationRunDetailDtoSchema,
  AssetDepreciationRunDtoSchema,
  AssetDepreciationScheduleDtoSchema,
  AssetDisposalDtoSchema,
  CreateDepreciationRunBodySchema,
  ReasonVersionBodySchema,
  VersionBodySchema,
  type AssetDepreciationRunDetailDto,
  type AssetDepreciationRunDto,
  type AssetDepreciationScheduleDto,
  type AssetDisposalDto,
  type CreateDepreciationRunBody,
  type ReasonVersionBody,
  type VersionBody,
} from '@bos/contracts';
import { call, callList, jsonInit, listQuery, seg } from '@/lib/api-procurement';
import type { Session } from './session';

const RUNS = '/v1/asset-depreciation-runs';
const ASSETS = '/v1/assets';

export function listDepreciationRuns(
  session: Session,
  query: { limit: number; offset: number },
): Promise<{ items: AssetDepreciationRunDto[]; total: number }> {
  return callList(session, listQuery(RUNS, query), AssetDepreciationRunDtoSchema);
}

export function getDepreciationRun(
  session: Session,
  id: string,
): Promise<AssetDepreciationRunDetailDto> {
  return call(session, `${RUNS}/${seg(id)}`, AssetDepreciationRunDetailDtoSchema);
}

export function createDepreciationRun(
  session: Session,
  body: CreateDepreciationRunBody,
  key: string,
): Promise<AssetDepreciationRunDetailDto> {
  return call(
    session,
    RUNS,
    AssetDepreciationRunDetailDtoSchema,
    jsonInit('POST', CreateDepreciationRunBodySchema.parse(body), key),
  );
}

export function submitDepreciationRun(
  session: Session,
  id: string,
  body: VersionBody,
  key: string,
): Promise<AssetDepreciationRunDetailDto> {
  return call(
    session,
    `${RUNS}/${seg(id)}/submit`,
    AssetDepreciationRunDetailDtoSchema,
    jsonInit('POST', VersionBodySchema.parse(body), key),
  );
}

export function reverseDepreciationRun(
  session: Session,
  id: string,
  body: ReasonVersionBody,
  key: string,
): Promise<AssetDepreciationRunDetailDto> {
  return call(
    session,
    `${RUNS}/${seg(id)}/reverse`,
    AssetDepreciationRunDetailDtoSchema,
    jsonInit('POST', ReasonVersionBodySchema.parse(body), key),
  );
}

export async function getAssetDisposal(
  session: Session,
  id: string,
): Promise<AssetDisposalDto | null> {
  // NestJS serialises a controller's `null` return as an empty 200 body, which `readBody` turns into `undefined`.
  const result = await call(
    session,
    `${ASSETS}/${seg(id)}/disposal`,
    AssetDisposalDtoSchema.nullable().optional(),
  );
  return result ?? null;
}

export function getAssetDepreciationSchedule(
  session: Session,
  id: string,
): Promise<AssetDepreciationScheduleDto> {
  return call(session, `${ASSETS}/${seg(id)}/depreciation`, AssetDepreciationScheduleDtoSchema);
}

export function disposeAsset(
  session: Session,
  id: string,
  body: import('@bos/contracts').DisposeAssetBody,
  key: string,
): Promise<AssetDisposalDto> {
  return call(
    session,
    `${ASSETS}/${seg(id)}/dispose`,
    AssetDisposalDtoSchema,
    jsonInit('POST', body, key),
  );
}
