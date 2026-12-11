// Contracts for comparing two revisions of one quotation (C33): `GET /v1/quotations/:id/compare?from&to`.
// Values are display strings the server builds from the two version DTOs; money stays a decimal string the
// screen formats. A field the viewer may not see (unit cost, internal cost, margin) is left out, never null.
import { z } from 'zod';

/** `?from&to`: two version ids of the same quotation. Equal ids answer 400 same_version. */
export const QuotationCompareQuerySchema = z.strictObject({
  from: z.guid(),
  to: z.guid(),
});
export type QuotationCompareQuery = z.infer<typeof QuotationCompareQuerySchema>;

export const COMPARE_CHANGE_KINDS = ['added', 'removed', 'changed', 'same'] as const;
export const CompareChangeKindSchema = z.enum(COMPARE_CHANGE_KINDS);
export type CompareChangeKind = z.infer<typeof CompareChangeKindSchema>;

/** One compared value. `from` null: absent in the older side; `to` null: absent in the newer side. */
export const CompareFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  from: z.string().nullable(),
  to: z.string().nullable(),
  change: CompareChangeKindSchema,
});
export type CompareField = z.infer<typeof CompareFieldSchema>;

/** One line position. Fields: description, quantity, unit, unit price, discount, tax code, line total; unit cost only with quotation.cost.read. */
export const CompareLineSchema = z.object({
  position: z.number().int().min(1),
  change: CompareChangeKindSchema,
  fields: z.array(CompareFieldSchema),
});
export type CompareLine = z.infer<typeof CompareLineSchema>;

const CompareSideSchema = z.object({
  versionId: z.guid(),
  revisionNo: z.number().int().min(1),
  status: z.string(),
});

export const QuotationCompareDtoSchema = z.object({
  quotationId: z.guid(),
  from: CompareSideSchema,
  to: CompareSideSchema,
  lines: z.array(CompareLineSchema),
  totals: z.array(CompareFieldSchema),
  terms: z.array(CompareFieldSchema),
  schedule: z.array(CompareFieldSchema),
});
export type QuotationCompareDto = z.infer<typeof QuotationCompareDtoSchema>;
