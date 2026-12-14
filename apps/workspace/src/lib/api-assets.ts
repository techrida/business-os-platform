import 'server-only';
import { z } from 'zod';
import {
  AssetClassDtoSchema,
  AssetSourceCandidateDtoSchema,
  FixedAssetDetailDtoSchema,
  FixedAssetDtoSchema,
} from '@bos/contracts';
import type {
  ActivateAssetBody,
  AssetClassDto,
  AssetListQuery,
  AssetSourceCandidateDto,
  AssignAssetBody,
  CreateAssetBody,
  CreateAssetClassBody,
  FixedAssetDetailDto,
  FixedAssetDto,
  UpdateAssetBody,
  UpdateAssetClassBody,
  VersionBody,
} from '@bos/contracts';
import { call, callList, jsonInit, listQuery, seg } from '@/lib/api-procurement';
import type { Session } from './session';
const classes = '/v1/asset-classes';
const assets = '/v1/assets';
export function listAssetClasses(session: Session): Promise<AssetClassDto[]> {
  return call(session, classes, z.array(AssetClassDtoSchema));
}
export function createAssetClass(
  session: Session,
  body: CreateAssetClassBody,
  key: string,
): Promise<AssetClassDto> {
  return call(session, classes, AssetClassDtoSchema, jsonInit('POST', body, key));
}
export function updateAssetClass(
  session: Session,
  id: string,
  body: UpdateAssetClassBody,
  key: string,
): Promise<AssetClassDto> {
  return call(session, `${classes}/${seg(id)}`, AssetClassDtoSchema, jsonInit('PATCH', body, key));
}
export function retireAssetClass(
  session: Session,
  id: string,
  body: VersionBody,
  key: string,
): Promise<AssetClassDto> {
  return call(
    session,
    `${classes}/${seg(id)}/retire`,
    AssetClassDtoSchema,
    jsonInit('POST', body, key),
  );
}
export type AssetListParams = Partial<AssetListQuery>;
export function listAssets(
  session: Session,
  query: AssetListParams,
): Promise<{ items: FixedAssetDto[]; total: number }> {
  return callList(
    session,
    listQuery(assets, query as Record<string, string | number | undefined>),
    FixedAssetDtoSchema,
  );
}
export function exportAssets(session: Session, query: AssetListParams): Promise<FixedAssetDto[]> {
  return call(session, `${assets}/export`, z.array(FixedAssetDtoSchema), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(query),
  });
}
export function searchAssetSources(
  session: Session,
  q: string,
): Promise<AssetSourceCandidateDto[]> {
  return call(
    session,
    listQuery(`${assets}/sources`, { q }),
    z.array(AssetSourceCandidateDtoSchema),
  );
}
export function getAsset(session: Session, id: string): Promise<FixedAssetDetailDto> {
  return call(session, `${assets}/${seg(id)}`, FixedAssetDetailDtoSchema);
}
export function createAsset(
  session: Session,
  body: CreateAssetBody,
  key: string,
): Promise<FixedAssetDetailDto> {
  return call(session, assets, FixedAssetDetailDtoSchema, jsonInit('POST', body, key));
}
export function updateAsset(
  session: Session,
  id: string,
  body: UpdateAssetBody,
  key: string,
): Promise<FixedAssetDetailDto> {
  return call(
    session,
    `${assets}/${seg(id)}`,
    FixedAssetDetailDtoSchema,
    jsonInit('PATCH', body, key),
  );
}
export function activateAsset(
  session: Session,
  id: string,
  body: ActivateAssetBody,
  key: string,
): Promise<FixedAssetDetailDto> {
  return call(
    session,
    `${assets}/${seg(id)}/activate`,
    FixedAssetDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}
export function assignAsset(
  session: Session,
  id: string,
  body: AssignAssetBody,
  key: string,
): Promise<FixedAssetDetailDto> {
  return call(
    session,
    `${assets}/${seg(id)}/assign`,
    FixedAssetDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}
