// Filled by unit C11 (names/commercial/api.md section 3.5). Created empty by C00 so that unit adds no index line.
import { z } from 'zod';

import { ContractTypeSchema } from './contracts-legal.js';
import { type DocumentLayout, DocumentLayoutSchema } from './document-style.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const guid = z.guid();
const isoDateTime = z.iso.datetime({ offset: true });
const expectedVersion = z.number().int().min(1);

export const DOCUMENT_TEMPLATE_TYPES = ['quotation', 'contract'] as const;
export const DocumentTemplateTypeSchema = z.enum(DOCUMENT_TEMPLATE_TYPES);
export type DocumentTemplateType = z.infer<typeof DocumentTemplateTypeSchema>;
export const DOCUMENT_TEMPLATE_STATUSES = ['draft', 'published', 'retired'] as const;
export const DocumentTemplateStatusSchema = z.enum(DOCUMENT_TEMPLATE_STATUSES);
export type DocumentTemplateStatus = z.infer<typeof DocumentTemplateStatusSchema>;

/** The block keys of a quotation template (keys.md 8.5 plus terms_conditions). The three without a body print fixed parts. */
export const QUOTATION_TEMPLATE_BLOCK_KEYS = [
  'intro',
  'line_table',
  'totals',
  'scope',
  'assumptions',
  'exclusions',
  'delivery_timeline',
  'terms_conditions',
  'payment_schedule',
  'payment_terms',
  'signature',
] as const;
export const BODYLESS_BLOCK_KEYS: ReadonlySet<string> = new Set([
  'line_table',
  'totals',
  'signature',
]);

export const TemplateBlockSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  title: z.string().trim().max(120),
  body: z.string().max(20000),
  shown: z.boolean(),
});
export type TemplateBlock = z.infer<typeof TemplateBlockSchema>;

export const TemplateSignatureBlockSchema = z.strictObject({
  companySignatoryLabel: text(120),
  customerAcceptanceLabel: text(120),
  showDate: z.boolean(),
  showStamp: z.boolean(),
});
export type TemplateSignatureBlock = z.infer<typeof TemplateSignatureBlockSchema>;

const blockList = z
  .array(TemplateBlockSchema)
  .min(1)
  .max(40)
  .refine(
    (blocks) => new Set(blocks.map((b) => b.key)).size === blocks.length,
    'block keys must be unique',
  );

export const TemplateSnapshotSchema = z.object({
  templateId: guid,
  name: z.string(),
  layout: DocumentLayoutSchema,
  blocks: z.array(TemplateBlockSchema),
  signatureBlock: TemplateSignatureBlockSchema,
  takenAt: isoDateTime,
});
export type TemplateSnapshot = z.infer<typeof TemplateSnapshotSchema>;

const contractTypeMatches = (
  b: { documentType: DocumentTemplateType; contractType: string | null },
  ctx: z.RefinementCtx,
) => {
  if ((b.documentType === 'contract') !== (b.contractType !== null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['contractType'],
      message: 'contract templates need a contract type, quotation templates none',
    });
  }
};

export const ListDocumentTemplatesQuerySchema = z.strictObject({
  documentType: DocumentTemplateTypeSchema.optional(),
  contractType: ContractTypeSchema.optional(),
  status: DocumentTemplateStatusSchema.optional(),
});
export type ListDocumentTemplatesQuery = z.infer<typeof ListDocumentTemplatesQuerySchema>;

export const CreateDocumentTemplateBodySchema = z
  .strictObject({
    documentType: DocumentTemplateTypeSchema,
    contractType: ContractTypeSchema.nullable(),
    name: text(120),
    layout: DocumentLayoutSchema,
    blocks: blockList,
    signatureBlock: TemplateSignatureBlockSchema,
    copiedFromId: guid.optional(),
  })
  .superRefine(contractTypeMatches);
export type CreateDocumentTemplateBody = z.infer<typeof CreateDocumentTemplateBodySchema>;

export const UpdateDocumentTemplateBodySchema = z.strictObject({
  name: text(120),
  layout: DocumentLayoutSchema,
  blocks: blockList,
  signatureBlock: TemplateSignatureBlockSchema,
  expectedVersion,
});
export type UpdateDocumentTemplateBody = z.infer<typeof UpdateDocumentTemplateBodySchema>;

export const TemplateActionBodySchema = z.strictObject({ expectedVersion });
export type TemplateActionBody = z.infer<typeof TemplateActionBodySchema>;

export const PreviewDocumentTemplateBodySchema = z
  .strictObject({
    documentType: DocumentTemplateTypeSchema,
    contractType: ContractTypeSchema.nullable(),
    layout: DocumentLayoutSchema,
    blocks: blockList,
    signatureBlock: TemplateSignatureBlockSchema,
  })
  .superRefine(contractTypeMatches);
export type PreviewDocumentTemplateBody = z.infer<typeof PreviewDocumentTemplateBodySchema>;

export const DocumentTemplateDtoSchema = z.object({
  id: guid,
  documentType: DocumentTemplateTypeSchema,
  contractType: ContractTypeSchema.nullable(),
  name: z.string(),
  status: DocumentTemplateStatusSchema,
  layout: DocumentLayoutSchema,
  blocks: z.array(TemplateBlockSchema),
  signatureBlock: TemplateSignatureBlockSchema,
  isDefault: z.boolean(),
  copiedFromId: guid.nullable(),
  publishedAt: isoDateTime.nullable(),
  publishedByName: z.string().nullable(),
  retiredAt: isoDateTime.nullable(),
  wordingConfirmedAt: isoDateTime.nullable(),
  wordingConfirmedByName: z.string().nullable(),
  version: z.number().int().min(1),
  updatedAt: isoDateTime,
});
export type DocumentTemplateDto = z.infer<typeof DocumentTemplateDtoSchema>;

/** The blocks of the built-in and migrated default quotation template: they print exactly what v0.5.8 prints. */
export const DEFAULT_QUOTATION_TEMPLATE_BLOCKS: readonly TemplateBlock[] = [
  { key: 'intro', title: '', body: '', shown: false },
  { key: 'line_table', title: 'Items', body: '', shown: true },
  { key: 'totals', title: 'Totals', body: '', shown: true },
  { key: 'scope', title: 'Scope', body: '{{quotation.scope}}', shown: true },
  { key: 'assumptions', title: 'Assumptions', body: '{{quotation.assumptions}}', shown: true },
  { key: 'exclusions', title: 'Exclusions', body: '{{quotation.exclusions}}', shown: true },
  {
    key: 'delivery_timeline',
    title: 'Delivery timeline',
    body: '{{quotation.delivery_timeline}}',
    shown: true,
  },
  {
    key: 'terms_conditions',
    title: 'Terms and conditions',
    body: '{{quotation.terms_and_conditions}}',
    shown: true,
  },
  { key: 'payment_schedule', title: 'Payment schedule', body: '', shown: true },
  { key: 'payment_terms', title: 'Payment terms', body: '', shown: true },
  { key: 'signature', title: 'Signature', body: '', shown: false },
];
export const DEFAULT_TEMPLATE_SIGNATURE_BLOCK: TemplateSignatureBlock = {
  companySignatoryLabel: 'Authorised signatory',
  customerAcceptanceLabel: 'Accepted by the customer',
  showDate: false,
  showStamp: false,
};
/** Stands in for a template row when an entity has none (an entity made after 0866). */
export const BUILT_IN_QUOTATION_TEMPLATE_ID = '00000000-0000-4000-8000-000000000c11';

export function builtInQuotationTemplate(
  layout: DocumentLayout,
  takenAt: string,
): TemplateSnapshot {
  return {
    templateId: BUILT_IN_QUOTATION_TEMPLATE_ID,
    name: 'Standard quotation',
    layout,
    blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt,
  };
}
