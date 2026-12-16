// Filled by units C18 (PortalListQuerySchema) and C16 (names/commercial/api.md section 3.7).
import { z } from 'zod';

/** One page of a portal list: `page` from 1, `limit` 1 to 100 (C18 portal payments; C17 portal contracts). */
export const PortalListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PortalListQuery = z.infer<typeof PortalListQuerySchema>;

const guid = z.guid();
const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

export const CONTRACT_CONSENT_TEXT_VERSION = '2026-12';
export const CONTRACT_CONSENT_TEXT = 'I have read and agree to this contract';
export const SIGNATURE_IMAGE_MAX_BYTES = 524288;

export const CONTRACT_SIGNATURE_REQUEST_STATUSES = [
  'sent',
  'partially_signed',
  'completed',
  'declined',
  'expired',
  'voided',
] as const;
export const ContractSignatureRequestStatusSchema = z.enum(CONTRACT_SIGNATURE_REQUEST_STATUSES);
export type ContractSignatureRequestStatus = z.infer<typeof ContractSignatureRequestStatusSchema>;
export const CONTRACT_SIGNER_PARTIES = ['customer', 'company'] as const;
export const ContractSignerPartySchema = z.enum(CONTRACT_SIGNER_PARTIES);
export type ContractSignerParty = z.infer<typeof ContractSignerPartySchema>;
export const CONTRACT_SIGNER_STATUSES = ['pending', 'signed', 'declined'] as const;
export const ContractSignerStatusSchema = z.enum(CONTRACT_SIGNER_STATUSES);
export type ContractSignerStatus = z.infer<typeof ContractSignerStatusSchema>;
export const CONTRACT_SIGNATURE_METHODS = ['typed', 'drawn'] as const;
export const ContractSignatureMethodSchema = z.enum(CONTRACT_SIGNATURE_METHODS);
export type ContractSignatureMethod = z.infer<typeof ContractSignatureMethodSchema>;
export const CONTRACT_SIGNATURE_EVENT_KINDS = [
  'created',
  'sent',
  'viewed',
  'code_sent',
  'signed',
  'declined',
  'reminded',
  'expired',
  'voided',
  'completed',
  'provider_event',
] as const;
export const ContractSignatureEventKindSchema = z.enum(CONTRACT_SIGNATURE_EVENT_KINDS);
export type ContractSignatureEventKind = z.infer<typeof ContractSignatureEventKindSchema>;

export const SignerInputSchema = z.strictObject({
  party: ContractSignerPartySchema,
  userId: guid,
  title: text(120).nullable().default(null),
});
export type SignerInput = z.infer<typeof SignerInputSchema>;

export const CreateSignatureRequestBodySchema = z
  .strictObject({
    /** Array order is the signing order. */
    signers: z.array(SignerInputSchema).min(2).max(6),
    /** Absent: today (Asia/Kathmandu) + `contracts.signing_expiry_days`. */
    expiresOn: isoDate.optional(),
    /** Of the contract version. */
    expectedVersion: z.number().int().min(1),
  })
  .superRefine((body, ctx) => {
    if (!body.signers.some((s) => s.party === 'customer'))
      ctx.addIssue({ code: 'custom', path: ['signers'], message: 'Add a customer signer.' });
    if (!body.signers.some((s) => s.party === 'company'))
      ctx.addIssue({ code: 'custom', path: ['signers'], message: 'Add a company signer.' });
    if (new Set(body.signers.map((s) => s.userId.toLowerCase())).size !== body.signers.length)
      ctx.addIssue({ code: 'custom', path: ['signers'], message: 'A person can sign only once.' });
  });
export type CreateSignatureRequestBody = z.infer<typeof CreateSignatureRequestBodySchema>;

export const VoidSignatureRequestBodySchema = z.strictObject({
  reason: text(1000),
  expectedVersion: z.number().int().min(1),
});
export type VoidSignatureRequestBody = z.infer<typeof VoidSignatureRequestBodySchema>;

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const CountersignBodySchema = z
  .strictObject({
    method: ContractSignatureMethodSchema,
    typedName: text(200).optional(),
    signatureDocumentId: guid.optional(),
    consent: z.literal(true),
    consentTextVersion: z.literal(CONTRACT_CONSENT_TEXT_VERSION),
    documentSha256: Sha256HexSchema,
  })
  .superRefine((body, ctx) => {
    if (body.method === 'typed' && body.typedName === undefined)
      ctx.addIssue({ code: 'custom', path: ['typedName'], message: 'Type your name.' });
    if (body.method === 'drawn' && body.signatureDocumentId === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['signatureDocumentId'],
        message: 'Draw your signature.',
      });
  });
export type CountersignBody = z.infer<typeof CountersignBodySchema>;

export const SignContractBodySchema = z
  .strictObject({
    method: ContractSignatureMethodSchema,
    typedName: text(200).optional(),
    signatureDocumentId: guid.optional(),
    consent: z.literal(true),
    consentTextVersion: z.literal(CONTRACT_CONSENT_TEXT_VERSION),
    documentSha256: Sha256HexSchema,
    code: z.string().regex(/^[0-9]{6}$/),
  })
  .superRefine((body, ctx) => {
    if (body.method === 'typed' && body.typedName === undefined)
      ctx.addIssue({ code: 'custom', path: ['typedName'], message: 'Type your name.' });
    if (body.method === 'drawn' && body.signatureDocumentId === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['signatureDocumentId'],
        message: 'Draw your signature.',
      });
  });
export type SignContractBody = z.infer<typeof SignContractBodySchema>;

export const RequestSigningCodeBodySchema = z.strictObject({});
export const SigningCodeSentSchema = z.object({ sentTo: z.string(), expiresAt: isoDateTime });
export type SigningCodeSent = z.infer<typeof SigningCodeSentSchema>;

export const DeclineContractBodySchema = z.strictObject({ reason: text(1000) });
export type DeclineContractBody = z.infer<typeof DeclineContractBodySchema>;

export const RecordSignedCopyBodySchema = z.strictObject({
  documentId: guid,
  signedOn: isoDate,
  signerNames: text(400),
  expectedVersion: z.number().int().min(1),
});
export type RecordSignedCopyBody = z.infer<typeof RecordSignedCopyBodySchema>;

/** Announce a drawn signature image before its bytes are sent (portal two-step upload). */
export const SignatureImageFileSchema = z.strictObject({
  filename: text(200),
  declaredMime: z.literal('image/png'),
  sizeBytes: z.number().int().min(1).max(SIGNATURE_IMAGE_MAX_BYTES),
});
export type SignatureImageFile = z.infer<typeof SignatureImageFileSchema>;
export const SignatureImageUploadSchema = z.object({
  documentId: guid,
  versionId: guid,
  uploadPath: z.string(),
});
export type SignatureImageUpload = z.infer<typeof SignatureImageUploadSchema>;

export const SignerDtoSchema = z.object({
  id: guid,
  seq: z.number().int().min(1),
  party: ContractSignerPartySchema,
  name: z.string(),
  title: z.string().nullable(),
  emailMasked: z.string(),
  status: ContractSignerStatusSchema,
  method: ContractSignatureMethodSchema.nullable(),
  signedAt: isoDateTime.nullable(),
  declineReason: z.string().nullable(),
  isCaller: z.boolean(),
});
export type SignerDto = z.infer<typeof SignerDtoSchema>;

export const SignatureEventDtoSchema = z.object({
  id: guid,
  kind: ContractSignatureEventKindSchema,
  at: isoDateTime,
  actorName: z.string(),
  signerName: z.string().nullable(),
});
export type SignatureEventDto = z.infer<typeof SignatureEventDtoSchema>;

export const SignatureRequestDtoSchema = z.object({
  id: guid,
  status: ContractSignatureRequestStatusSchema,
  documentSha256: Sha256HexSchema,
  expiresAt: isoDateTime,
  sentAt: isoDateTime,
  sentByName: z.string(),
  signers: z.array(SignerDtoSchema),
  events: z.array(SignatureEventDtoSchema),
  completedAt: isoDateTime.nullable(),
  completedSha256: Sha256HexSchema.nullable(),
  voidReason: z.string().nullable(),
  version: z.number().int().min(1),
});
export type SignatureRequestDto = z.infer<typeof SignatureRequestDtoSchema>;

/** The people the Send for signature dialog offers (NEW route, section 15 choice 8). */
export const SignerCandidateSchema = z.object({
  userId: guid,
  name: z.string(),
  email: z.string(),
});
export type SignerCandidate = z.infer<typeof SignerCandidateSchema>;
export const SignerCandidatesDtoSchema = z.object({
  customer: z.array(SignerCandidateSchema),
  company: z.array(SignerCandidateSchema),
});
export type SignerCandidatesDto = z.infer<typeof SignerCandidatesDtoSchema>;
