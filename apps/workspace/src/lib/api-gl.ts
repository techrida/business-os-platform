import 'server-only';

import { z } from 'zod';
import {
  GlAccountDtoSchema,
  GlAccountRoleDtoSchema,
  GlLinkOwnerDtoSchema,
  GlAccountLinkDtoSchema,
  GlConfigChangeDtoSchema,
  type GlAccountDto,
  type GlAccountListQuery,
  type CreateGlAccountBody,
  type UpdateGlAccountBody,
  type RetireGlAccountBody,
  type GlAccountRoleDto,
  type SetGlAccountRolesBody,
  type GlLinkOwnerDto,
  type GlAccountLinkDto,
  type GlAccountLinkListQuery,
  type SetGlAccountLinksBody,
  type GlConfigChangeDto,
  type GlConfigChangeListQuery,
} from '@bos/contracts';
import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';
export type GlWrite<T> =
  { status: 'applied'; value: T } | { status: 'pending'; change: GlConfigChangeDto };

function asGlWrite<T>(value: T | GlConfigChangeDto): GlWrite<T> {
  const change = GlConfigChangeDtoSchema.safeParse(value);
  return change.success
    ? { status: 'pending', change: change.data }
    : { status: 'applied', value: value as T };
}
async function write<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  method: string,
  body: unknown,
  key: string,
): Promise<GlWrite<T>> {
  return asGlWrite<T>(
    await call(
      session,
      path,
      z.union([GlConfigChangeDtoSchema, schema]),
      jsonInit(method, body, key),
    ),
  );
}

export function listGlAccounts(
  session: Session,
  query: Partial<GlAccountListQuery> = {},
): Promise<GlAccountDto[]> {
  return call(session, listQuery(ROOT + '/accounts', query), z.array(GlAccountDtoSchema));
}
/** Export is a POST because the API records an audit row. */
export function exportGlAccounts(
  session: Session,
  query: Partial<GlAccountListQuery> = {},
): Promise<GlAccountDto[]> {
  return call(session, ROOT + '/accounts/export', z.array(GlAccountDtoSchema), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(query),
  });
}
export function createGlAccount(
  session: Session,
  body: CreateGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return write(session, ROOT + '/accounts', GlAccountDtoSchema, 'POST', body, idempotencyKey);
}
export function updateGlAccount(
  session: Session,
  id: string,
  body: UpdateGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return write(
    session,
    ROOT + '/accounts/' + seg(id),
    GlAccountDtoSchema,
    'PATCH',
    body,
    idempotencyKey,
  );
}
export function retireGlAccount(
  session: Session,
  id: string,
  body: RetireGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return write(
    session,
    ROOT + '/accounts/' + seg(id) + '/retire',
    GlAccountDtoSchema,
    'POST',
    body,
    idempotencyKey,
  );
}
export function loadGlChartTemplate(
  session: Session,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto[]>> {
  return write(
    session,
    ROOT + '/accounts/template',
    z.array(GlAccountDtoSchema),
    'POST',
    { template: 'default' },
    idempotencyKey,
  );
}
export function listGlAccountRoles(session: Session): Promise<GlAccountRoleDto[]> {
  return call(session, ROOT + '/account-roles', z.array(GlAccountRoleDtoSchema));
}
export function setGlAccountRoles(
  session: Session,
  body: SetGlAccountRolesBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountRoleDto[]>> {
  return write(
    session,
    ROOT + '/account-roles',
    z.array(GlAccountRoleDtoSchema),
    'PUT',
    body,
    idempotencyKey,
  );
}
export function listGlLinkOwners(session: Session): Promise<GlLinkOwnerDto[]> {
  return call(session, ROOT + '/link-owners', z.array(GlLinkOwnerDtoSchema));
}
export function listGlAccountLinks(
  session: Session,
  query: GlAccountLinkListQuery = {},
): Promise<GlAccountLinkDto[]> {
  return call(session, listQuery(ROOT + '/account-links', query), z.array(GlAccountLinkDtoSchema));
}
export function setGlAccountLinks(
  session: Session,
  body: SetGlAccountLinksBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountLinkDto[]>> {
  return write(
    session,
    ROOT + '/account-links',
    z.array(GlAccountLinkDtoSchema),
    'PUT',
    body,
    idempotencyKey,
  );
}
export function listGlConfigChanges(
  session: Session,
  query: Partial<GlConfigChangeListQuery> = {},
): Promise<{ items: GlConfigChangeDto[]; total: number }> {
  return callList(session, listQuery(ROOT + '/config-changes', query), GlConfigChangeDtoSchema);
}
export function withdrawGlConfigChange(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<GlConfigChangeDto> {
  return call(
    session,
    ROOT + '/config-changes/' + seg(id) + '/withdraw',
    GlConfigChangeDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}
