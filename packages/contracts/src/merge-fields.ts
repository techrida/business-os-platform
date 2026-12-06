// Filled by unit C11 (names/commercial/api.md section 3.5). Created empty by C00 so that unit adds no index line.
import { z } from 'zod';

import { type DocumentTemplateType, DocumentTemplateTypeSchema } from './document-templates.js';

/** The value of each merge field for one document, by key. */
export type MergeValues = Readonly<Record<string, string>>;

const PARTY_FIELDS = [
  'customer.legal_name',
  'customer.address',
  'customer.tax_number',
  'contact.name',
  'contact.email',
] as const;
const ISSUER_FIELDS = [
  'issuer.legal_name',
  'issuer.address',
  'issuer.tax_number',
  'issuer.signatory_name',
  'issuer.signatory_title',
] as const;

/** The fields a template of each type may name (names/commercial/keys.md 8.5). None reaches cost, margin or rates. */
export const MERGE_FIELDS: Readonly<Record<DocumentTemplateType, readonly string[]>> = {
  quotation: [
    ...PARTY_FIELDS,
    'quotation.number',
    'quotation.issue_date_ad',
    'quotation.issue_date_bs',
    'quotation.valid_until_ad',
    'quotation.valid_until_bs',
    'quotation.subtotal',
    'quotation.discount',
    'quotation.tax_summary',
    'quotation.total',
    'quotation.total_in_words',
    'quotation.scope',
    'quotation.assumptions',
    'quotation.exclusions',
    'quotation.delivery_timeline',
    'quotation.terms_and_conditions',
    'quotation.payment_schedule',
    'quotation.payment_terms',
    ...ISSUER_FIELDS,
  ],
  contract: [
    ...PARTY_FIELDS,
    ...ISSUER_FIELDS,
    'contract.number',
    'contract.title',
    'contract.type',
    'contract.effective_from_ad',
    'contract.effective_from_bs',
    'contract.effective_to_ad',
    'contract.effective_to_bs',
    'contract.amount',
    'contract.amount_in_words',
    'contract.currency',
    'quotation.number',
    'quotation.scope',
    'quotation.payment_schedule',
    'quotation.payment_terms',
  ],
};

/** The fields whose values are stored rich text (the editor's HTML); every other value is plain text. */
export const RICH_MERGE_FIELDS: ReadonlySet<string> = new Set([
  'quotation.scope',
  'quotation.assumptions',
  'quotation.exclusions',
  'quotation.delivery_timeline',
  'quotation.terms_and_conditions',
]);

/** What the template editor shows for each field: its label and a sample value. */
export const MERGE_FIELD_LABELS: Readonly<Record<string, { label: string; sample: string }>> = {
  'customer.legal_name': { label: 'Customer legal name', sample: 'Himal Traders Pvt. Ltd.' },
  'customer.address': { label: 'Customer address', sample: '1 Durbar Marg, Kathmandu' },
  'customer.tax_number': { label: 'Customer PAN/VAT number', sample: '301234567' },
  'contact.name': { label: 'Contact name', sample: 'Sita Rai' },
  'contact.email': { label: 'Contact email', sample: 'sita@himal.example' },
  'quotation.number': { label: 'Quotation number', sample: 'QT-2082-0042 Rev 2' },
  'quotation.issue_date_ad': { label: 'Issue date (AD)', sample: '8 Nov 2026' },
  'quotation.issue_date_bs': { label: 'Issue date (BS)', sample: '22 Kartik 2083 BS' },
  'quotation.valid_until_ad': { label: 'Valid until (AD)', sample: '23 Nov 2026' },
  'quotation.valid_until_bs': { label: 'Valid until (BS)', sample: '7 Mangsir 2083 BS' },
  'quotation.subtotal': { label: 'Subtotal', sample: 'NPR 9,66,000.00' },
  'quotation.discount': { label: 'Discount', sample: 'NPR 48,300.00' },
  'quotation.tax_summary': { label: 'Tax summary', sample: 'VAT 13%: NPR 1,19,301.00' },
  'quotation.total': { label: 'Total', sample: 'NPR 10,37,001.00' },
  'quotation.total_in_words': {
    label: 'Total in words',
    sample: 'Ten lakh thirty-seven thousand one rupees only',
  },
  'quotation.scope': { label: 'Scope', sample: 'Supply and install the inventory system' },
  'quotation.assumptions': { label: 'Assumptions', sample: 'Site access is available' },
  'quotation.exclusions': { label: 'Exclusions', sample: 'Civil works' },
  'quotation.delivery_timeline': { label: 'Delivery timeline', sample: '6 weeks' },
  'quotation.terms_and_conditions': {
    label: 'Terms and conditions',
    sample: 'Prices are valid for 15 days',
  },
  'quotation.payment_schedule': {
    label: 'Payment schedule',
    sample: 'Advance 60%: NPR 6,22,200.60; Delivery 40%: NPR 4,14,800.40',
  },
  'quotation.payment_terms': { label: 'Payment terms', sample: 'Net 30' },
  'issuer.legal_name': { label: 'Our legal name', sample: 'Techrida Pvt. Ltd.' },
  'issuer.address': { label: 'Our address', sample: '1 Durbar Marg, Kathmandu, Nepal' },
  'issuer.tax_number': { label: 'Our PAN/VAT number', sample: '609876543' },
  'issuer.signatory_name': { label: 'Our signatory', sample: 'Amanda Vance' },
  'issuer.signatory_title': { label: "Our signatory's title", sample: 'Director' },
  'contract.number': { label: 'Contract number', sample: 'CON-2083-0007' },
  'contract.title': { label: 'Contract title', sample: 'Inventory system rollout' },
  'contract.type': { label: 'Contract type', sample: 'Fixed price' },
  'contract.effective_from_ad': { label: 'Starts (AD)', sample: '1 Dec 2026' },
  'contract.effective_from_bs': { label: 'Starts (BS)', sample: '16 Mangsir 2083 BS' },
  'contract.effective_to_ad': { label: 'Ends (AD)', sample: '30 Nov 2027' },
  'contract.effective_to_bs': { label: 'Ends (BS)', sample: '15 Mangsir 2084 BS' },
  'contract.amount': { label: 'Contract amount', sample: 'NPR 10,37,001.00' },
  'contract.amount_in_words': {
    label: 'Amount in words',
    sample: 'Ten lakh thirty-seven thousand one rupees only',
  },
  'contract.currency': { label: 'Currency', sample: 'NPR' },
};

export const MergeFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  sample: z.string(),
});
export type MergeField = z.infer<typeof MergeFieldSchema>;
export const MergeFieldListSchema = z.object({
  documentType: DocumentTemplateTypeSchema,
  fields: z.array(MergeFieldSchema),
});
export type MergeFieldList = z.infer<typeof MergeFieldListSchema>;

/** Merge tokens in `text`: `{{ key }}`, spaces inside the braces allowed. */
export const MERGE_TOKEN = /\{\{([^{}]*)\}\}/g;

/** The keys `text` names that a template of `documentType` may not use, once each, in order of first appearance. */
export function unknownMergeFields(text: string, documentType: DocumentTemplateType): string[] {
  const allowed = new Set(MERGE_FIELDS[documentType]);
  const unknown = new Set<string>();
  for (const match of text.matchAll(MERGE_TOKEN)) {
    const key = (match[1] ?? '').trim();
    if (!allowed.has(key)) unknown.add(key);
  }
  return [...unknown];
}

/** `text` with each merge token replaced by its value ('' when it has none). The renderer escapes the result. */
export function renderMerge(text: string, values: MergeValues): string {
  return text.replace(MERGE_TOKEN, (_token, key: string) => values[key.trim()] ?? '');
}

/** The fields a template of `documentType` may use, with their labels and samples. */
export function mergeFieldList(documentType: DocumentTemplateType): MergeFieldList {
  return {
    documentType,
    fields: MERGE_FIELDS[documentType].map((key) => ({ key, ...MERGE_FIELD_LABELS[key]! })),
  };
}
