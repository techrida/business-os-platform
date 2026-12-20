// Shared row types, mappers and small auth helpers for the party kernel. Keeps the service files free of
// duplicated row-to-DTO mapping and of cross-service circular imports.
import {
  type PartyAlias,
  type PartyContactDto,
  type PartyDto,
  type PartyEmail,
  type PartyPhone,
  type PartyRole,
  type Permission,
} from '@bos/contracts';
import {
  partyAliases,
  partyRoles,
  parties,
  type PartyAliasRow,
  type PartyContactRow,
} from '@bos/db';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { partyVersion, sortPartyRoles, storedCountry } from './parties.normalize';

export type PartyQuery = Db | DbTransaction;
export type PartyRow = typeof parties.$inferSelect;
export type PartyRoleRow = typeof partyRoles.$inferSelect;
export type { PartyAliasRow, PartyContactRow };

/** The permission that lets a role owner create or attach each role (R-3). */
export function roleWritePermission(role: PartyRole): Permission {
  if (role === 'customer') return 'customer.write';
  if (role === 'vendor') return 'vendor.write';
  return 'partners.write';
}

/** True when `error` (or the pg error drizzle wraps as `cause`) is a unique violation of `constraint`. */
export function isUnique(error: unknown, constraint: string): boolean {
  for (
    let e: unknown = error, depth = 0;
    typeof e === 'object' && e !== null && depth < 3;
    depth++
  ) {
    const {
      code,
      constraint: name,
      cause,
    } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && code.length === 5) {
      return code === '23505' && name === constraint;
    }
    e = cause;
  }
  return false;
}

export const partyNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Party not found' });

export const partyContactNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Contact not found' });

export const forbiddenNoPermission = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/** Parties are written by staff only: a portal caller holding a write grant by mistake is still refused. */
export function assertPartyStaff(principal: Principal): void {
  if (principal.orgKind !== 'staff') throw forbiddenNoPermission();
}

export const partyTenantPolicyIndex = 'party_contacts_tenant_party_primary_unique';
export const partyPanIndex = 'parties_tenant_pan_vat_no_unique';

/** The roles of each party in `partyIds`, each list in canonical order (customer, vendor, partner). */
export async function loadPartyRoles(
  q: PartyQuery,
  tenantId: string,
  partyIds: readonly string[],
): Promise<Map<string, PartyRole[]>> {
  const byParty = new Map<string, PartyRole[]>(partyIds.map((id) => [id, []]));
  if (partyIds.length === 0) return byParty;
  const rows = await q
    .select({ partyId: partyRoles.partyId, role: partyRoles.role })
    .from(partyRoles)
    .where(and(eq(partyRoles.tenantId, tenantId), inArray(partyRoles.partyId, [...partyIds])));
  for (const row of rows) {
    byParty.get(row.partyId)?.push(row.role);
  }
  for (const [id, roles] of byParty) {
    byParty.set(id, sortPartyRoles(roles));
  }
  return byParty;
}

/** The legacy code aliases of each party in `partyIds`. */
export async function loadPartyAliases(
  q: PartyQuery,
  tenantId: string,
  partyIds: readonly string[],
): Promise<Map<string, PartyAlias[]>> {
  const byParty = new Map<string, PartyAlias[]>(partyIds.map((id) => [id, []]));
  if (partyIds.length === 0) return byParty;
  const rows = await q
    .select()
    .from(partyAliases)
    .where(and(eq(partyAliases.tenantId, tenantId), inArray(partyAliases.partyId, [...partyIds])))
    .orderBy(asc(partyAliases.createdAt), asc(partyAliases.id));
  for (const row of rows) {
    byParty.get(row.partyId)?.push({
      id: row.id,
      partyId: row.partyId,
      code: row.code,
      kind: row.kind,
    });
  }
  return byParty;
}

/** Loads the party row of this tenant, or undefined when it is missing or another tenant's. */
export async function loadPartyRow(
  q: PartyQuery,
  tenantId: string,
  partyId: string,
  lock = false,
): Promise<PartyRow | undefined> {
  const query = q
    .select()
    .from(parties)
    .where(and(eq(parties.tenantId, tenantId), eq(parties.id, partyId)))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

/** The unified party DTO, with contacts when supplied (detail reads only). */
export function toPartyDto(
  row: PartyRow,
  roles: readonly PartyRole[],
  aliases: readonly PartyAlias[],
  contacts?: readonly PartyContactDto[],
): PartyDto {
  const base = {
    id: row.id,
    code: row.code,
    legalName: row.legalName,
    website: row.website,
    panVatNo: row.panVatNo,
    industry: row.industry,
    kind: row.kind,
    vatRegistered: row.vatRegistered,
    addressLine: row.addressLine,
    addressCity: row.addressCity,
    country: storedCountry(row.country),
    defaultCurrency: row.defaultCurrency as PartyDto['defaultCurrency'],
    roles: [...roles],
    aliases: [...aliases],
    version: partyVersion(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  return contacts === undefined ? base : { ...base, contacts: [...contacts] };
}

/** One party contact as the API returns it, with its emails and numbers. */
export function toPartyContactDto(
  row: PartyContactRow,
  phones: readonly PartyPhone[],
  emails: readonly PartyEmail[],
): PartyContactDto {
  const list: PartyEmail[] =
    emails.length > 0
      ? [...emails]
      : row.emailNorm === null
        ? []
        : [{ email: row.emailNorm, label: null, isPrimary: true }];
  const primary = list.find((email) => email.isPrimary);
  return {
    id: row.id,
    partyId: row.partyId,
    fullName: row.fullName,
    title: row.title,
    email: row.emailNorm ?? primary?.email ?? null,
    emails: list,
    country: storedCountry(row.country),
    phones: [...phones],
    isPrimary: row.isPrimary,
    receivesBilling: row.receivesBilling,
    receivesProcurement: row.receivesProcurement,
    portalContact: row.portalContact,
    removedAt: row.removedAt === null ? null : row.removedAt.toISOString(),
    version: row.version,
  };
}
