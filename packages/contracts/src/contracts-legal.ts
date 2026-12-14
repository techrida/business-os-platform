// Filled by units C11 (CONTRACT_TYPES) and C14 (names/commercial/api.md section 3.6). Created empty by C00 so that unit adds no index line.
import { z } from 'zod';

import { SignerDtoSchema, SignatureRequestDtoSchema, Sha256HexSchema } from './contract-signing.js';

import { limitOffset } from './list-query.js';
import { CurrencySchema, DecimalString } from './money.js';

/** The eight contract types (names/commercial/tables.md section 5; C14 adds the contract schemas below). */
export const CONTRACT_TYPES = [
  'fixed_price',
  'time_material',
  'retainer_amc',
  'subscription',
  'hardware_sale',
  'nda',
  'sla',
  'partnership',
] as const;
export const ContractTypeSchema = z.enum(CONTRACT_TYPES);
export type ContractType = z.infer<typeof ContractTypeSchema>;

const guid = z.guid();
const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);

/** The types that sell something: they must come from an accepted quotation version. */
export const COMMERCIAL_CONTRACT_TYPES = [
  'fixed_price',
  'time_material',
  'retainer_amc',
  'subscription',
  'hardware_sale',
] as const satisfies readonly ContractType[];

export const CONTRACT_STATUSES = ['draft', 'active', 'expired', 'terminated', 'cancelled'] as const;
export const ContractStatusSchema = z.enum(CONTRACT_STATUSES);
export type ContractStatus = z.infer<typeof ContractStatusSchema>;

export const CONTRACT_VERSION_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'returned',
  'rejected',
  'out_for_signature',
  'signed',
  'declined',
  'expired',
  'superseded',
  'discarded',
] as const;
export const ContractVersionStatusSchema = z.enum(CONTRACT_VERSION_STATUSES);
export type ContractVersionStatus = z.infer<typeof ContractVersionStatusSchema>;

export const CONTRACT_SIGNED_VIA = ['in_app', 'upload'] as const;
export const ContractSignedViaSchema = z.enum(CONTRACT_SIGNED_VIA);
export type ContractSignedVia = z.infer<typeof ContractSignedViaSchema>;

export const ContractClauseSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  title: text(200),
  body: z.string().max(20000),
});
export type ContractClause = z.infer<typeof ContractClauseSchema>;

export const ContractMergedValuesSchema = z.record(z.string().max(80), z.string().max(4000));
export type ContractMergedValues = z.infer<typeof ContractMergedValuesSchema>;

/** `POST /v1/contracts` (Idempotency-Key header). */
export const CreateContractBodySchema = z
  .strictObject({
    contractType: ContractTypeSchema,
    templateId: guid.optional(),
    quotationVersionId: guid.optional(),
    customerId: guid.optional(),
    contactId: guid.optional(),
    title: text(200),
    effectiveFrom: isoDate.nullable().default(null),
    effectiveTo: isoDate.nullable().default(null),
  })
  .superRefine((b, ctx) => {
    const commercial = (COMMERCIAL_CONTRACT_TYPES as readonly string[]).includes(b.contractType);
    if (commercial && (b.quotationVersionId === undefined || b.customerId !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['quotationVersionId'],
        message: 'a commercial contract needs quotationVersionId and no customerId',
      });
    }
    if (!commercial && (b.customerId === undefined || b.quotationVersionId !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['customerId'],
        message: 'this contract type needs customerId and no quotationVersionId',
      });
    }
    if (b.effectiveFrom !== null && b.effectiveTo !== null && b.effectiveTo < b.effectiveFrom) {
      ctx.addIssue({
        code: 'custom',
        path: ['effectiveTo'],
        message: 'the end is before the start',
      });
    }
  });
export type CreateContractBody = z.infer<typeof CreateContractBodySchema>;

/** `PATCH /v1/contracts/:id/versions/:vid`. `expectedVersion` is the version row's. */
export const UpdateContractVersionBodySchema = z.strictObject({
  title: text(200).optional(),
  effectiveFrom: isoDate.nullable().optional(),
  effectiveTo: isoDate.nullable().optional(),
  clauses: z
    .array(ContractClauseSchema)
    .min(1)
    .max(60)
    .refine((cs) => new Set(cs.map((c) => c.key)).size === cs.length, 'clause keys must be unique'),
  expectedVersion,
});
export type UpdateContractVersionBody = z.infer<typeof UpdateContractVersionBodySchema>;

/** Submit and discard. `expectedVersion` is the version row's. */
export const SubmitContractVersionBodySchema = z.strictObject({ expectedVersion });
export type SubmitContractVersionBody = z.infer<typeof SubmitContractVersionBodySchema>;

/** `POST /v1/contracts/:id/revise`. `expectedVersion` is the contract's. */
export const ReviseContractBodySchema = z.strictObject({ reason: text(1000), expectedVersion });
export type ReviseContractBody = z.infer<typeof ReviseContractBodySchema>;

export const TerminateContractBodySchema = z.strictObject({ reason: text(1000), expectedVersion });
export type TerminateContractBody = z.infer<typeof TerminateContractBodySchema>;

export const CONTRACT_LIST_VIEWS = ['all', 'awaiting_signature'] as const;

export const ListContractsQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  type: ContractTypeSchema.optional(),
  status: ContractStatusSchema.optional(),
  customer: guid.optional(),
  owner: guid.optional(),
  view: z.enum(CONTRACT_LIST_VIEWS).default('all'),
  // Paging as the quotations list (ListQuotationsQuerySchema): limit and offset.
  ...limitOffset(),
});
export type ListContractsQuery = z.infer<typeof ListContractsQuerySchema>;

export const ContractListItemSchema = z.object({
  id: guid,
  number: z.string(),
  title: z.string(),
  contractType: ContractTypeSchema,
  status: ContractStatusSchema,
  versionStatus: ContractVersionStatusSchema,
  customer: z.object({ id: guid, name: z.string() }),
  currency: CurrencySchema.nullable(),
  amount: DecimalString.nullable(),
  signedAt: isoDateTime.nullable(),
  effectiveTo: isoDate.nullable(),
  ownerName: z.string(),
});
export type ContractListItem = z.infer<typeof ContractListItemSchema>;

export const ContractVersionDtoSchema = z.object({
  id: guid,
  versionNo: z.number().int().min(1),
  status: ContractVersionStatusSchema,
  quotationVersionId: guid.nullable(),
  templateId: guid,
  templateName: z.string(),
  clauses: z.array(ContractClauseSchema),
  clausesEdited: z.boolean(),
  changeReason: z.string().nullable(),
  currency: CurrencySchema.nullable(),
  amount: DecimalString.nullable(),
  amountNpr: DecimalString.nullable(),
  renderState: z.enum(['none', 'pending', 'rendered', 'failed']),
  /** Hex of rendered_sha256. */
  renderedSha256: z.string().nullable(),
  approvalRequestId: guid.nullable(),
  submittedAt: isoDateTime.nullable(),
  approvedAt: isoDateTime.nullable(),
  signedAt: isoDateTime.nullable(),
  signedVia: ContractSignedViaSchema.nullable(),
  signedCopyDocumentId: guid.nullable(),
  createdByName: z.string(),
  version: z.number().int().min(1),
});
export type ContractVersionDto = z.infer<typeof ContractVersionDtoSchema>;

export const ContractCapabilitiesSchema = z.object({
  edit: z.boolean(),
  submit: z.boolean(),
  discard: z.boolean(),
  revise: z.boolean(),
  send: z.boolean(),
  countersign: z.boolean(),
  voidRequest: z.boolean(),
  remind: z.boolean(),
  recordSignedCopy: z.boolean(),
  terminate: z.boolean(),
});
export type ContractCapabilities = z.infer<typeof ContractCapabilitiesSchema>;

export const ContractDtoSchema = z.object({
  id: guid,
  number: z.string(),
  title: z.string(),
  contractType: ContractTypeSchema,
  status: ContractStatusSchema,
  customer: z.object({ id: guid, name: z.string() }),
  contact: z.object({ id: guid, name: z.string() }).nullable(),
  quotation: z.object({ id: guid, number: z.string() }).nullable(),
  salesOrder: z.object({ id: guid, number: z.string().nullable() }).nullable(),
  project: z.object({ id: guid, name: z.string() }).nullable(),
  effectiveFrom: isoDate.nullable(),
  effectiveTo: isoDate.nullable(),
  terminatedAt: isoDateTime.nullable(),
  terminateReason: z.string().nullable(),
  ownerName: z.string(),
  currentVersion: ContractVersionDtoSchema,
  versions: z.array(
    z.object({
      id: guid,
      versionNo: z.number().int(),
      status: ContractVersionStatusSchema,
      createdAt: isoDateTime,
    }),
  ),
  /** The newest signing request of the current version, any status; null when none was sent. */
  signatureRequest: SignatureRequestDtoSchema.nullable(),
  can: ContractCapabilitiesSchema,
  version: z.number().int().min(1),
});
export type ContractDto = z.infer<typeof ContractDtoSchema>;

/** What the PDF retry answers (202). */
export const ContractPdfRetryDtoSchema = z.object({ state: z.literal('queued') });
export type ContractPdfRetryDto = z.infer<typeof ContractPdfRetryDtoSchema>;

export const PORTAL_CONTRACT_STATES = [
  'awaiting_signature',
  'signed',
  'declined',
  'expired',
  'ended',
] as const;
export const PortalContractStateSchema = z.enum(PORTAL_CONTRACT_STATES);
export type PortalContractState = z.infer<typeof PortalContractStateSchema>;

export const PortalContractListItemSchema = z.object({
  id: guid,
  number: z.string(),
  title: z.string(),
  contractType: ContractTypeSchema,
  state: PortalContractStateSchema,
  sentAt: isoDateTime.nullable(),
  signedAt: isoDateTime.nullable(),
  effectiveTo: isoDate.nullable(),
});
export type PortalContractListItem = z.infer<typeof PortalContractListItemSchema>;

export const PortalContractDtoSchema = PortalContractListItemSchema.extend({
  documentSha256: Sha256HexSchema.nullable(),
  expiresAt: isoDateTime.nullable(),
  signers: z.array(SignerDtoSchema),
  canSign: z.boolean(),
  canDecline: z.boolean(),
  consentText: z.string(),
  consentTextVersion: z.string(),
  signerName: z.string().nullable(),
  signerTitle: z.string().nullable(),
  companyName: z.string(),
});
export type PortalContractDto = z.infer<typeof PortalContractDtoSchema>;
