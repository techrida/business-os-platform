import 'server-only';

import {
  GL_CONFIG_CHANGE_KINDS,
  GL_CONFIG_CHANGE_STATUSES,
  GlAccountDtoSchema,
  GlAccountLinkDtoSchema,
  GlAccountRoleDtoSchema,
  GlConfigChangeDtoSchema,
  GlLinkOwnerDtoSchema,
  type CreateGlAccountBody,
  type GlAccountDto,
  type GlAccountLinkDto,
  type GlAccountLinkListQuery,
  type GlAccountListQuery,
  type GlAccountRoleDto,
  type GlConfigChangeDto,
  type GlConfigChangeListQuery,
  type GlLinkOwnerDto,
  type RetireGlAccountBody,
  type SetGlAccountLinksBody,
  type SetGlAccountRolesBody,
  type UpdateGlAccountBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the chart of accounts routes (`/v1/gl/...`, P7 unit F04). Server-only: every
 * call carries the user's access token, and every write takes the Idempotency-Key as a required argument.
 *
 * A chart, role or link write answers the value it applied (200 or 201) while the books are in setup, or the stored
 * change waiting for a second Finance person (202) from trial on. `call` does not expose the status, so the answer is
 * told apart by its shape (`asGlWrite`).
 */

export type GlWrite<T> =
  | { status: 'applied'; value: T }
  | { status: 'pending'; change: GlConfigChangeDto };

const KINDS: readonly string[] = GL_CONFIG_CHANGE_KINDS;
const STATUSES: readonly string[] = GL_CONFIG_CHANGE_STATUSES;

function isChange(body: unknown): body is GlConfigChangeDto {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const { kind, status } = body as { kind?: unknown; status?: unknown };
  return (
    typeof kind === 'string' &&
    KINDS.includes(kind) &&
    typeof status === 'string' &&
    STATUSES.includes(status)
  );
}

async function asGlWrite<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit,
): Promise<GlWrite<T>> {
  const body = await call(session, path, z.union([GlConfigChangeDtoSchema, schema]), init);
  return isChange(body) ? { status: 'pending', change: body } : { status: 'applied', value: body };
}

const ACCOUNTS = '/v1/gl/accounts';
const ROLES = '/v1/gl/account-roles';
const LINKS = '/v1/gl/account-links';
const CHANGES = '/v1/gl/config-changes';

/** `GET /v1/gl/accounts` (needs `gl.account.read`): the whole chart in tree order, no paging. */
export function listGlAccounts(
  session: Session,
  query?: Partial<GlAccountListQuery>,
): Promise<GlAccountDto[]> {
  return call(
    session,
    listQuery(ACCOUNTS, {
      type: query?.type,
      status: query?.status,
      q: query?.q,
      postable: query?.postable,
      export: query?.export,
    }),
    z.array(GlAccountDtoSchema),
  );
}

export function createGlAccount(
  session: Session,
  body: CreateGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return asGlWrite(session, ACCOUNTS, GlAccountDtoSchema, jsonInit('POST', body, idempotencyKey));
}

export function updateGlAccount(
  session: Session,
  id: string,
  body: UpdateGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return asGlWrite(
    session,
    `${ACCOUNTS}/${seg(id)}`,
    GlAccountDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

export function retireGlAccount(
  session: Session,
  id: string,
  body: RetireGlAccountBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto>> {
  return asGlWrite(
    session,
    `${ACCOUNTS}/${seg(id)}/retire`,
    GlAccountDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `POST /v1/gl/accounts/template`: loads the default chart into an empty entity (409 `gl_chart_not_empty`). */
export function loadGlChartTemplate(
  session: Session,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountDto[]>> {
  return asGlWrite(
    session,
    `${ACCOUNTS}/template`,
    z.array(GlAccountDtoSchema),
    jsonInit('POST', { template: 'default' }, idempotencyKey),
  );
}

/** `GET /v1/gl/account-roles`: every role in `GL_ACCOUNT_ROLES` order, with its current account or none. */
export function listGlAccountRoles(session: Session): Promise<GlAccountRoleDto[]> {
  return call(session, ROLES, z.array(GlAccountRoleDtoSchema));
}

export function setGlAccountRoles(
  session: Session,
  body: SetGlAccountRolesBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountRoleDto[]>> {
  return asGlWrite(
    session,
    ROLES,
    z.array(GlAccountRoleDtoSchema),
    jsonInit('PUT', body, idempotencyKey),
  );
}

/** `GET /v1/gl/link-owners`: each kind of record that can be linked to an account, with its rows. */
export function listGlLinkOwners(session: Session): Promise<GlLinkOwnerDto[]> {
  return call(session, '/v1/gl/link-owners', z.array(GlLinkOwnerDtoSchema));
}

export function listGlAccountLinks(
  session: Session,
  query?: GlAccountLinkListQuery,
): Promise<GlAccountLinkDto[]> {
  return call(
    session,
    listQuery(LINKS, { ownerType: query?.ownerType, ownerId: query?.ownerId }),
    z.array(GlAccountLinkDtoSchema),
  );
}

export function setGlAccountLinks(
  session: Session,
  body: SetGlAccountLinksBody,
  idempotencyKey: string,
): Promise<GlWrite<GlAccountLinkDto[]>> {
  return asGlWrite(
    session,
    LINKS,
    z.array(GlAccountLinkDtoSchema),
    jsonInit('PUT', body, idempotencyKey),
  );
}

/** `GET /v1/gl/config-changes`: newest first, with the total of all matches from `X-Total-Count`. */
export function listGlConfigChanges(
  session: Session,
  query?: Partial<GlConfigChangeListQuery>,
): Promise<{ items: GlConfigChangeDto[]; total: number }> {
  return callList(
    session,
    listQuery(CHANGES, { status: query?.status, limit: query?.limit, offset: query?.offset }),
    GlConfigChangeDtoSchema,
  );
}

/** `POST /v1/gl/config-changes/:id/withdraw`: only the requester (403 `not_requester`), only while pending. */
export function withdrawGlConfigChange(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<GlConfigChangeDto> {
  return call(
    session,
    `${CHANGES}/${seg(id)}/withdraw`,
    GlConfigChangeDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}
