// Contracts of the unified multi-role party (v0.8.0): one organization (`app.parties`), its roles
// (`app.party_roles`), legacy code aliases (`app.party_aliases`), shared contacts (`app.party_contacts`) and the
// Q-5 action-gate readiness and Q-7 near-match shapes used by the API, workspace and importer.
import { z } from 'zod';

import { CountryCodeSchema } from './countries.js';
import { PanVatNoSchema } from './crm.js';
import {
  contactEmailAliasProblem,
  EmailSchema,
  PartyEmailsSchema,
  type PartyEmailInput,
} from './emails.js';
import { CurrencySchema } from './money.js';
import { PartyPhonesSchema } from './phones.js';
import { WebsiteSchema } from './website.js';

import {
  PARTY_ACTIONS,
  PARTY_ALIAS_KINDS,
  PARTY_IMPORT_RESOLUTIONS,
  PARTY_KINDS,
  PARTY_NEAR_MATCH_REASONS,
  PARTY_READINESS_FIELDS,
  PARTY_ROLES,
} from './constants/parties.js';
export {
  PARTY_ACTIONS,
  PARTY_ALIAS_KINDS,
  PARTY_IMPORT_RESOLUTIONS,
  PARTY_KINDS,
  PARTY_NEAR_MATCH_REASONS,
  PARTY_READINESS_FIELDS,
  PARTY_ROLES,
} from './constants/parties.js';

const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

// ---------------------------------------------------------------------------------------------
// Roles, aliases and vocabulary
// ---------------------------------------------------------------------------------------------

export const PartyRoleSchema = z.enum(PARTY_ROLES);
export type PartyRole = z.infer<typeof PartyRoleSchema>;

export const PartyKindSchema = z.enum(PARTY_KINDS);
export type PartyKind = z.infer<typeof PartyKindSchema>;

export const PartyAliasKindSchema = z.enum(PARTY_ALIAS_KINDS);
export type PartyAliasKind = z.infer<typeof PartyAliasKindSchema>;

/** A legacy code (old customer number, old vendor party code) kept searchable beside the neutral party code (R-2). */
export const PartyAliasSchema = z.strictObject({
  id: z.guid(),
  partyId: z.guid(),
  code: z.string().min(1).max(64),
  kind: PartyAliasKindSchema,
});
export type PartyAlias = z.infer<typeof PartyAliasSchema>;

export const AddPartyRoleBodySchema = z.strictObject({
  role: PartyRoleSchema,
});
export type AddPartyRoleBody = z.infer<typeof AddPartyRoleBodySchema>;

// ---------------------------------------------------------------------------------------------
// Contacts (shared across every role of the party, with per-role use flags)
// ---------------------------------------------------------------------------------------------

/** The legacy single `email` beside the `emails` list must name the primary email when both are sent. */
function refineContactEmailAlias(
  body: { email?: string | undefined; emails?: PartyEmailInput[] | undefined },
  ctx: z.RefinementCtx,
): void {
  const problem = contactEmailAliasProblem(body.email, body.emails);
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem, path: ['email'] });
}

const partyContactFields = {
  fullName: text(200),
  title: text(100).optional(),
  email: EmailSchema.optional(),
  emails: PartyEmailsSchema.optional(),
  country: CountryCodeSchema.default('NP'),
  phones: PartyPhonesSchema.default([]),
  receivesBilling: z.boolean().default(false),
  receivesProcurement: z.boolean().default(false),
  portalContact: z.boolean().default(false),
};

/** One contact as the API returns it, with its flags and full email list (I-1, R-4). */
export const PartyContactDtoSchema = z.strictObject({
  id: z.guid(),
  partyId: z.guid(),
  fullName: z.string(),
  title: z.string().nullable(),
  /** The primary email, kept in sync with `emails` for existing callers. */
  email: z.string().nullable(),
  /** Every email of the contact, primary first, then in saved order (one primary, no repeats). */
  emails: PartyEmailsSchema.default([]),
  country: CountryCodeSchema,
  phones: PartyPhonesSchema,
  isPrimary: z.boolean(),
  receivesBilling: z.boolean(),
  receivesProcurement: z.boolean(),
  portalContact: z.boolean(),
  /** Always null in the contact list (removed contacts are left out); set on a removed contact read elsewhere. */
  removedAt: isoDateTime.nullable(),
  version: z.number().int().min(1),
});
export type PartyContactDto = z.infer<typeof PartyContactDtoSchema>;

export const CreatePartyContactBodySchema = z
  .strictObject({
    ...partyContactFields,
    isPrimary: z.boolean().default(false),
  })
  .superRefine(refineContactEmailAlias);
export type CreatePartyContactBody = z.infer<typeof CreatePartyContactBodySchema>;

export const UpdatePartyContactBodySchema = z
  .strictObject({
    fullName: text(200).optional(),
    title: text(100).optional(),
    email: EmailSchema.optional(),
    emails: PartyEmailsSchema.optional(),
    country: CountryCodeSchema.optional(),
    phones: PartyPhonesSchema.optional(),
    isPrimary: z.boolean().optional(),
    receivesBilling: z.boolean().optional(),
    receivesProcurement: z.boolean().optional(),
    portalContact: z.boolean().optional(),
    expectedVersion: z.number().int().min(1),
  })
  .superRefine(refineContactEmailAlias);
export type UpdatePartyContactBody = z.infer<typeof UpdatePartyContactBodySchema>;

// ---------------------------------------------------------------------------------------------
// Party (organization)
// ---------------------------------------------------------------------------------------------

/** A party has an address only when both its line and city are filled; one without the other is refused. */
function refineAddressPair(
  body: { addressLine?: string | null | undefined; addressCity?: string | null | undefined },
  ctx: z.RefinementCtx,
): void {
  const line = body.addressLine ?? null;
  const city = body.addressCity ?? null;
  if ((line === null) !== (city === null)) {
    ctx.addIssue({
      code: 'custom',
      path: [line === null ? 'addressLine' : 'addressCity'],
      message: 'give both address line and address city, or neither',
    });
  }
}

/** The unified organization DTO. `code` is the neutral party number; legacy codes sit in `aliases`. */
export const PartyDtoSchema = z.strictObject({
  id: z.guid(),
  /** The neutral party number (PTY-<FY>-00001, or PTY-LEGACY-XXXXXX for migrated rows). */
  code: z.string().min(1).max(32),
  legalName: z.string(),
  website: z.string().nullable(),
  panVatNo: PanVatNoSchema.nullable(),
  industry: z.string().nullable(),
  kind: PartyKindSchema,
  vatRegistered: z.boolean(),
  addressLine: z.string().nullable(),
  addressCity: z.string().nullable(),
  country: CountryCodeSchema,
  defaultCurrency: CurrencySchema.nullable(),
  roles: z.array(PartyRoleSchema),
  aliases: z.array(PartyAliasSchema),
  /** Contacts, primary first. Sent on the detail read; absent on list rows. */
  contacts: z.array(PartyContactDtoSchema).optional(),
  version: z.number().int().min(1),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type PartyDto = z.infer<typeof PartyDtoSchema>;

/**
 * `POST /v1/parties`: an organization with at least one role and its first contact (legal_name + contact_name are
 * the only required fields, Q-1/Q-2). `kind` is derived from the country when left out (Q-4).
 */
export const CreatePartyBodySchema = z
  .strictObject({
    legalName: text(200),
    website: WebsiteSchema.optional(),
    panVatNo: PanVatNoSchema.optional(),
    industry: text(100).optional(),
    kind: PartyKindSchema.optional(),
    vatRegistered: z.boolean().default(false),
    addressLine: z.string().trim().min(1).max(500).nullable().optional(),
    addressCity: z.string().trim().min(1).max(100).nullable().optional(),
    country: CountryCodeSchema.default('NP'),
    defaultCurrency: CurrencySchema.optional(),
    roles: z.array(PartyRoleSchema).min(1),
    contact: z.strictObject(partyContactFields).superRefine(refineContactEmailAlias),
  })
  .superRefine(refineAddressPair);
export type CreatePartyBody = z.infer<typeof CreatePartyBodySchema>;

export const UpdatePartyBodySchema = z
  .strictObject({
    legalName: text(200).optional(),
    /** `null` clears the website. */
    website: WebsiteSchema.nullable().optional(),
    panVatNo: PanVatNoSchema.nullable().optional(),
    industry: text(100).nullable().optional(),
    kind: PartyKindSchema.optional(),
    vatRegistered: z.boolean().optional(),
    /** `null` clears the address pair; both line and city move together. */
    addressLine: z.string().trim().min(1).max(500).nullable().optional(),
    addressCity: z.string().trim().min(1).max(100).nullable().optional(),
    country: CountryCodeSchema.optional(),
    defaultCurrency: CurrencySchema.nullable().optional(),
    expectedVersion: z.number().int().min(1),
  })
  .superRefine(refineAddressPair);
export type UpdatePartyBody = z.infer<typeof UpdatePartyBodySchema>;

// ---------------------------------------------------------------------------------------------
// Q-5 action-gate readiness and Q-7 near matches
// ---------------------------------------------------------------------------------------------

export const PartyActionSchema = z.enum(PARTY_ACTIONS);
export type PartyAction = z.infer<typeof PartyActionSchema>;

export const PartyReadinessFieldSchema = z.enum(PARTY_READINESS_FIELDS);
export type PartyReadinessField = z.infer<typeof PartyReadinessFieldSchema>;

export const PartyReadinessIssueSchema = z.strictObject({
  field: PartyReadinessFieldSchema,
  message: z.string().min(1).max(300),
});
export type PartyReadinessIssue = z.infer<typeof PartyReadinessIssueSchema>;

/** Whether one action is allowed now, and every field that blocks it (Q-5, Q-6). */
export const PartyReadinessDtoSchema = z.strictObject({
  /** Null for a pre-create check (e.g. quick-create before the party exists). */
  partyId: z.guid().nullable(),
  action: PartyActionSchema,
  ready: z.boolean(),
  issues: z.array(PartyReadinessIssueSchema),
});
export type PartyReadinessDto = z.infer<typeof PartyReadinessDtoSchema>;

export const PartyNearMatchReasonSchema = z.enum(PARTY_NEAR_MATCH_REASONS);
export type PartyNearMatchReason = z.infer<typeof PartyNearMatchReasonSchema>;

/** An existing party offered as a possible match for an import row (Q-7). */
export const PartyNearMatchSchema = z.strictObject({
  partyId: z.guid(),
  code: z.string().min(1).max(32),
  legalName: z.string(),
  panVatNo: PanVatNoSchema.nullable(),
  roles: z.array(PartyRoleSchema),
  reason: PartyNearMatchReasonSchema,
});
export type PartyNearMatch = z.infer<typeof PartyNearMatchSchema>;

export const PartyImportResolutionSchema = z.enum(PARTY_IMPORT_RESOLUTIONS);
export type PartyImportResolution = z.infer<typeof PartyImportResolutionSchema>;

export const PartyImportRowChoiceSchema = z.strictObject({
  resolution: PartyImportResolutionSchema,
  /** The existing party to attach to; required when `resolution` is `attach`. */
  targetPartyId: z.guid().optional(),
});
export type PartyImportRowChoice = z.infer<typeof PartyImportRowChoiceSchema>;
