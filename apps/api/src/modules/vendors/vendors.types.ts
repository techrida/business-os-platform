// Request and response shapes that only the vendors routes use. The create body, the vendor and account DTOs and
// the contact body live in @bos/contracts (vendors.ts); what that file does not define is local here: the list
// query, the PATCH bodies, the lifecycle reason, the contact view and the account create body.
import {
  AddressLinesSchema,
  contactEmailAliasProblem,
  CountryCodeSchema,
  CurrencySchema,
  EmailSchema,
  limitOffset,
  multi,
  PanVatNoSchema,
  PartyEmailsSchema,
  PartyPhonesSchema,
  searchParam,
  VendorKindSchema,
  VendorStatusSchema,
  WebsiteSchema,
  type VendorDto,
} from '@bos/contracts';
import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
/**
 * GET /v1/vendors?q&status&kind&limit&offset. `status` and `kind` may repeat (`?status=approved&status=draft`):
 * values of one filter are OR-ed, filters are AND-ed. An unknown value or key is a 400.
 */
export const ListVendorsQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(VendorStatusSchema),
  kind: multi(VendorKindSchema),
  ...limitOffset({ max: 100, fallback: 50 }),
});
export type ListVendorsQuery = z.infer<typeof ListVendorsQuerySchema>;

export interface VendorList {
  items: VendorDto[];
  total: number;
}

/**
 * PATCH /v1/vendors/:id. `kind` and `country` may change after create (D10) because the foreign rule ties them
 * together: a body that sends one must leave the pair valid with the stored other (a foreign vendor is outside
 * Nepal, any other kind is in it), and the service refuses a Nepal vendor left without a PAN. `legalName`, `pan`,
 * `kind` and `country` lock once the vendor is approved. Before approval, changing one resets a submitted or approved
 * KYB case to draft (documents are uploaded again) and sends an under-review vendor back to pending_kyc. The PAN has the loose shape here; the service holds a Nepal vendor to nine digits against the
 * country the vendor will have (FX9). `address` replaces both lines and city, and `null` clears them.
 */
export const UpdateVendorBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  legalName: text(200).optional(),
  kind: VendorKindSchema.optional(),
  country: CountryCodeSchema.optional(),
  /** `null` clears the PAN; a domestic vendor may be without one only while draft (0985). */
  pan: PanVatNoSchema.nullable().optional(),
  /** `null` clears the website (0985). */
  website: WebsiteSchema.nullable().optional(),
  address: AddressLinesSchema.nullable().optional(),
  vatRegistered: z.boolean().optional(),
  ownerUserId: z.guid().optional(),
});
export type UpdateVendorBody = z.infer<typeof UpdateVendorBodySchema>;

/**
 * POST /v1/vendors/:id/submit-kyc. `expectedStatus` is the status the caller's button was drawn for; a different
 * current status is a 409, so a stale button never runs the other move of this endpoint. Optional for callers that
 * send no body.
 */
export const SubmitKycBodySchema = z.strictObject({
  expectedStatus: VendorStatusSchema.optional(),
});
export type SubmitKycBody = z.infer<typeof SubmitKycBodySchema>;

/**
 * GET /v1/vendors/name-matches?legalName=: the vendors whose legal name matches the one being added once case,
 * spaces, punctuation and company-form words are ignored (TR-Q12d). A warning only: creating is never refused.
 */
export const VendorNameMatchesQuerySchema = z.strictObject({ legalName: text(200) });
export type VendorNameMatchesQuery = z.infer<typeof VendorNameMatchesQuerySchema>;

export const VendorNameMatchSchema = z.strictObject({
  id: z.guid(),
  legalName: z.string(),
  status: VendorStatusSchema,
});
export interface VendorNameMatches {
  matches: z.infer<typeof VendorNameMatchSchema>[];
}

/**
 * GET /v1/vendors/:id/review-readiness: whether the vendor's KYB case is submitted (or approved), the state
 * `submit-kyc` checks before pending_kyc -> under_review, and whether the vendor profile is ready to start or
 * approve KYB (address, a contact phone or email, and a valid 9-digit PAN for a domestic vendor). The screens draw
 * "Send for review" only when kybSubmitted is true.
 */
export const VendorReviewReadinessSchema = z.strictObject({
  kybSubmitted: z.boolean(),
  profileReady: z.boolean(),
  missing: z.array(z.enum(['address', 'contact', 'pan'])),
});
export type VendorReviewReadiness = z.infer<typeof VendorReviewReadinessSchema>;

/** Body of suspend, block and archive: why, for the audit trail (the table has no reason column). */
export const VendorReasonBodySchema = z.strictObject({ reason: text(500) });
export type VendorReasonBody = z.infer<typeof VendorReasonBodySchema>;

/**
 * POST /v1/vendors/:id/archive. `expectedStatus` is the status the caller's button was drawn for ("Discard vendor"
 * on a draft or pending_kyc vendor, "Archive vendor" on a blocked one); a different current status is a 409, so a
 * stale Discard dialog never archives a vendor that has moved on. Optional for older callers.
 */
export const ArchiveVendorBodySchema = z.strictObject({
  reason: text(500),
  expectedStatus: VendorStatusSchema.optional(),
});

/**
 * A contact as the API returns it: the contract defines only the request body. `phones` lists the primary first,
 * then the rest in the order they were sent (FX9).
 */
export const VendorContactDtoSchema = z.strictObject({
  id: z.guid(),
  vendorPartyId: z.guid(),
  name: z.string(),
  /** The primary email, kept in sync with `emails` for existing callers. */
  email: z.string().nullable(),
  /** Every email of the contact, primary first, then in saved order (0985). */
  emails: PartyEmailsSchema.default([]),
  country: CountryCodeSchema,
  phones: PartyPhonesSchema,
  role: z.string().nullable(),
  isPrimary: z.boolean(),
  version: z.number().int().min(1),
});
export type VendorContactDto = z.infer<typeof VendorContactDtoSchema>;

/**
 * PATCH /v1/vendors/:id/contacts/:contactId. Only the keys sent change; `null` clears an optional field. `phones`,
 * when sent, replaces the contact's whole list (`[]` removes every number); it has no default, so an edit that
 * leaves it out keeps the stored numbers.
 */
export const UpdateVendorContactBodySchema = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    name: text(120).optional(),
    /** `null` clears the primary email; or send `emails: []`. */
    email: EmailSchema.nullable().optional(),
    emails: PartyEmailsSchema.optional(),
    country: CountryCodeSchema.optional(),
    phones: PartyPhonesSchema.optional(),
    role: text(80).nullable().optional(),
    isPrimary: z.boolean().optional(),
  })
  .superRefine((body, ctx) => {
    const problem = contactEmailAliasProblem(body.email, body.emails);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem, path: ['email'] });
  });
export type UpdateVendorContactBody = z.infer<typeof UpdateVendorContactBodySchema>;

/**
 * POST /v1/vendors/:id/accounts: the vendor's terms with a legal entity of the tenant (default: the acting one).
 * The contract has only the DTO. A term is a `payment_terms` row of the tenant; the currency is NPR when omitted.
 */
export const CreateVendorAccountBodySchema = z.strictObject({
  organizationId: z.guid().optional(),
  paymentTermId: z.guid().optional(),
  defaultCurrency: CurrencySchema.optional(),
});
export type CreateVendorAccountBody = z.infer<typeof CreateVendorAccountBodySchema>;
