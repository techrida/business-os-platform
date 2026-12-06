import type { ContractType, DocumentTemplateStatus, DocumentTemplateType } from '@bos/contracts';

export const DOCUMENT_TYPE_LABELS: Record<DocumentTemplateType, string> = {
  quotation: 'Quotation',
  contract: 'Contract',
};
export const STATUS_LABELS: Record<DocumentTemplateStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  retired: 'Retired',
};
export const STATUS_TONES: Record<DocumentTemplateStatus, 'neutral' | 'success' | 'disabled'> = {
  draft: 'neutral',
  published: 'success',
  retired: 'disabled',
};
export const CONTRACT_TYPE_LABELS: Record<ContractType, string> = {
  fixed_price: 'Fixed price',
  time_material: 'Time and materials',
  retainer_amc: 'Retainer / AMC',
  subscription: 'Subscription',
  hardware_sale: 'Hardware sale',
  nda: 'NDA',
  sla: 'SLA',
  partnership: 'Partnership',
};
/** Names of the fixed quotation blocks, shown when a block has no title. */
export const QUOTATION_BLOCK_NAMES: Record<string, string> = {
  intro: 'Introduction',
  line_table: 'Items table',
  totals: 'Totals',
  scope: 'Scope',
  assumptions: 'Assumptions',
  exclusions: 'Exclusions',
  delivery_timeline: 'Delivery timeline',
  terms_conditions: 'Terms and conditions',
  payment_schedule: 'Payment schedule',
  payment_terms: 'Payment terms',
  signature: 'Customer acceptance',
};
/** What a block without a body prints, shown in place of the Body field. */
export const BODYLESS_NOTES: Record<string, string> = {
  line_table: 'Prints the line items. Its place is fixed.',
  totals: 'Prints the totals. Its place is fixed.',
  signature: 'Prints a customer acceptance box with the label below.',
};

/** The API's `details.fields` for unknown_merge_field is one comma-joined string (`'a.b,c'`), not an array. */
export function unknownFieldKeys(details: unknown): string[] {
  const raw = (details as { fields?: unknown } | null | undefined)?.fields;
  return typeof raw === 'string' ? raw.split(',').filter(Boolean) : [];
}

export const unknownFieldsMessage = (fields: readonly string[]): string =>
  `These fields do not exist: ${fields.map((f) => `{{${f}}}`).join(', ')}.`;
