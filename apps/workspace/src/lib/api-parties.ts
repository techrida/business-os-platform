import 'server-only';

import {
  type CreatePartyBody,
  type CreatePartyContactBody,
  type PartyAction,
  type PartyContactDto,
  PartyContactDtoSchema,
  type PartyDto,
  PartyDtoSchema,
  type PartyReadinessDto,
  PartyReadinessDtoSchema,
  type PartyRole,
  PartyRoleSchema,
  type UpdatePartyBody,
  type UpdatePartyContactBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, listQuery, seg } from './api-call';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the unified party routes (`/v1/parties`, its roles, contacts and readiness).
 * Server-only: every call carries the user's access token. Each response is parsed with the contracts' schemas, so
 * an API that drifts from the contract fails here (502) instead of rendering `undefined`.
 *
 * Writes send no Idempotency-Key: the parties routes take none. A party update and every contact change carry
 * `expectedVersion` instead, so a stale form is refused with 409 rather than applied twice.
 */

export interface PartyList {
  items: PartyDto[];
  total: number;
}

const PartyListSchema = z.strictObject({
  items: z.array(PartyDtoSchema),
  total: z.number().int().min(0),
});

export interface ListPartiesQuery {
  /** Matches the legal name, the neutral code, the PAN/VAT or a legacy alias. */
  q?: string;
  /** One role or several; sent as repeated keys. */
  role?: PartyRole | readonly PartyRole[];
  /** `true` lists only parties missing a core profile detail; `false` only the complete ones. */
  incomplete?: boolean;
  limit?: number;
  offset?: number;
}

/** `GET /v1/parties`: a page of organizations (without contacts) and the full count. */
export function listParties(session: Session, query: ListPartiesQuery = {}): Promise<PartyList> {
  const roles =
    query.role === undefined
      ? undefined
      : typeof query.role === 'string'
        ? [query.role]
        : [...query.role];
  return call(
    session,
    listQuery('/v1/parties', {
      q: query.q,
      role: roles?.map((role) => PartyRoleSchema.parse(role)),
      incomplete: query.incomplete === undefined ? undefined : query.incomplete ? 'true' : 'false',
      limit: query.limit,
      offset: query.offset,
    }),
    PartyListSchema,
  );
}

/** `GET /v1/parties/:id`: the organization with roles, aliases and live contacts. */
export function getParty(session: Session, id: string): Promise<PartyDto> {
  return call(session, `/v1/parties/${seg(id)}`, PartyDtoSchema);
}

/** `POST /v1/parties`: the organization, its initial role(s) and its first contact. 409 for a taken PAN/VAT. */
export function createParty(session: Session, body: CreatePartyBody): Promise<PartyDto> {
  return call(session, '/v1/parties', PartyDtoSchema, jsonInit('POST', body));
}

/** `PATCH /v1/parties/:id`: identity fields only. A stale `expectedVersion` is 409. */
export function updateParty(
  session: Session,
  id: string,
  body: UpdatePartyBody,
): Promise<PartyDto> {
  return call(session, `/v1/parties/${seg(id)}`, PartyDtoSchema, jsonInit('PATCH', body));
}

/** `POST /v1/parties/:id/roles`: attaches a role (R-3) and answers the updated party. */
export function attachPartyRole(session: Session, id: string, role: PartyRole): Promise<PartyDto> {
  return call(
    session,
    `/v1/parties/${seg(id)}/roles`,
    PartyDtoSchema,
    jsonInit('POST', { role: PartyRoleSchema.parse(role) }),
  );
}

/** `GET /v1/parties/:id/contacts`: the live contacts, primary first. */
export function listPartyContacts(session: Session, id: string): Promise<PartyContactDto[]> {
  return call(session, `/v1/parties/${seg(id)}/contacts`, z.array(PartyContactDtoSchema));
}

/** `POST /v1/parties/:id/contacts`: adds a contact (a party needs at least one, Q-2). */
export function createPartyContact(
  session: Session,
  id: string,
  body: CreatePartyContactBody,
): Promise<PartyContactDto> {
  return call(
    session,
    `/v1/parties/${seg(id)}/contacts`,
    PartyContactDtoSchema,
    jsonInit('POST', body),
  );
}

/** `PATCH /v1/parties/:id/contacts/:contactId`: `phones` and `emails` replace their lists. */
export function updatePartyContact(
  session: Session,
  id: string,
  contactId: string,
  body: UpdatePartyContactBody,
): Promise<PartyContactDto> {
  return call(
    session,
    `/v1/parties/${seg(id)}/contacts/${seg(contactId)}`,
    PartyContactDtoSchema,
    jsonInit('PATCH', body),
  );
}

/**
 * `DELETE /v1/parties/:id/contacts/:contactId`: soft-removes the contact. 409 `last_contact` when it is the party's
 * last live contact (Q-2). Answers 204, so nothing is parsed.
 */
export function removePartyContact(
  session: Session,
  id: string,
  contactId: string,
  expectedVersion: number,
): Promise<void> {
  return call(
    session,
    `/v1/parties/${seg(id)}/contacts/${seg(contactId)}`,
    z.void(),
    jsonInit('DELETE', { expectedVersion }),
  );
}

/** `GET /v1/parties/:id/readiness?action=`: one action's Q-5 readiness. */
export function getPartyReadiness(
  session: Session,
  id: string,
  action: PartyAction,
): Promise<PartyReadinessDto>;
/** `GET /v1/parties/:id/readiness`: every action's readiness, in `PARTY_ACTIONS` order. */
export function getPartyReadiness(session: Session, id: string): Promise<PartyReadinessDto[]>;
export function getPartyReadiness(
  session: Session,
  id: string,
  action?: PartyAction,
): Promise<PartyReadinessDto | PartyReadinessDto[]> {
  const path = listQuery(`/v1/parties/${seg(id)}/readiness`, { action });
  return action === undefined
    ? call(session, path, z.array(PartyReadinessDtoSchema))
    : call(session, path, PartyReadinessDtoSchema);
}
