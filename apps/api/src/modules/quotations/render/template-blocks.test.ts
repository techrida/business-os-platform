// The template's text sections (unit C11): a block that is one rich field prints as the coded section did, mixed text
// is escaped plain text, hidden, empty and fixed blocks print nothing, and the merge values cover exactly the
// quotation catalogue. No database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/quotations/render/template-blocks.test.ts
import {
  builtInQuotationTemplate,
  CustomerQuotationViewSchema,
  DEFAULT_NUMBER_SYSTEMS,
  defaultPortalDisplay,
  deriveBrandPalette,
  EMPTY_SNAPSHOT_COMPANY_PROFILE,
  MERGE_FIELDS,
  richTextToHtml,
  type TemplateBlock,
  type TemplateSnapshot,
} from '@bos/contracts';
import { DEFAULT_CUSTOMER_DATE_FORMAT, formatMoney } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import type { RenderContext } from './layouts/shared.js';
import { quotationMergeValues, renderTemplateBlocks } from './template-blocks.js';

const withBlocks = (blocks: TemplateBlock[]): TemplateSnapshot => ({
  ...builtInQuotationTemplate('banded', '2026-11-19T00:00:00.000Z'),
  blocks,
});

const address = { line: '1 Durbar Marg', city: 'Kathmandu' };

const view = CustomerQuotationViewSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  display: defaultPortalDisplay(),
  number: 'QT-2082-0042',
  revisionNo: 2,
  status: 'sent',
  issueDate: '2026-11-08',
  validUntil: '2026-11-23',
  currency: 'USD',
  issuer: { legalName: 'Techrida Pvt. Ltd.', panVatNo: '301234567', country: 'NP', address },
  customer: { legalName: 'Himal Traders Pvt. Ltd.', panVatNo: 'ABC-12345', country: 'NP', address },
  contact: { fullName: 'Sita Rai', email: 'sita@himal.example' },
  scope: 'Supply and install 12 panels',
  assumptions: 'Site access is available',
  exclusions: null,
  termsAndConditions: null,
  deliveryTimeline: '6 weeks',
  paymentTermName: 'Net 30',
  paymentSchedule: [{ label: 'Advance', percent: '60', amount: '2440800.00' }],
  lines: [],
  totals: {
    subtotal: '3665000.00',
    discountAmount: '65000.00',
    taxableAmount: '3600000.00',
    taxAmount: '468000.00',
    total: '4068000.00',
  },
  taxSummary: [{ label: 'VAT', percent: '13', base: '3600000.00', tax: '468000.00' }],
  file: null,
});

const ctx: RenderContext = {
  view,
  palette: deriveBrandPalette('#1d4ed8'),
  profile: {
    ...EMPTY_SNAPSHOT_COMPANY_PROFILE,
    displayName: 'Techrida',
    panVatNo: '609876543',
    signatoryName: 'Amanda Vance',
    signatoryTitle: 'Director',
  },
  numberSystems: DEFAULT_NUMBER_SYSTEMS,
  dateFormat: DEFAULT_CUSTOMER_DATE_FORMAT,
  showBs: true,
  logo: null,
  logoChosen: false,
  signature: null,
};

describe('renderTemplateBlocks', () => {
  it('a block that is one rich field prints it as the coded section did', () => {
    const value = '<p>Install <strong>12</strong> panels</p>';
    const blocks = renderTemplateBlocks(
      withBlocks([{ key: 'scope', title: 'Scope', body: '{{quotation.scope}}', shown: true }]),
      { 'quotation.scope': value },
    );
    expect(blocks).toEqual([
      {
        key: 'scope',
        title: 'Scope',
        html: `<section class="block"><h2>Scope</h2><div class="rich">${richTextToHtml(value)}</div></section>`,
      },
    ]);
  });

  it('mixed text is escaped and rich values become plain', () => {
    const [block] = renderTemplateBlocks(
      withBlocks([
        {
          key: 'intro',
          title: '',
          body: 'Dear {{customer.legal_name}}: {{quotation.scope}}',
          shown: true,
        },
      ]),
      { 'customer.legal_name': '<script>x</script> Ltd', 'quotation.scope': '<p>Install</p>' },
    );
    expect(block?.html).toContain('&lt;script&gt;');
    expect(block?.html).toContain('Install');
    expect(block?.html).not.toContain('<script>');
    expect(block?.html).not.toContain('<p>Install</p>');
  });

  it('hidden, empty and fixed blocks print nothing', () => {
    const blocks = renderTemplateBlocks(
      withBlocks([
        { key: 'scope', title: 'Scope', body: '{{quotation.scope}}', shown: false },
        { key: 'exclusions', title: 'Exclusions', body: '{{quotation.exclusions}}', shown: true },
        { key: 'line_table', title: 'Items', body: '', shown: true },
        { key: 'totals', title: 'Totals', body: '', shown: true },
        { key: 'signature', title: 'Signature', body: '', shown: true },
        { key: 'intro', title: '', body: 'Dear {{contact.name}},', shown: true },
      ]),
      { 'quotation.scope': 'Install', 'quotation.exclusions': '', 'contact.name': 'Sita Rai' },
    );
    expect(blocks.map((b) => b.key)).toEqual(['intro']);
    expect(blocks[0]?.html).toMatch(/^<section class="block"><div class="rich">/);
    expect(blocks[0]?.html).toContain('Dear Sita Rai,');
  });
});

describe('quotationMergeValues', () => {
  it('merge values cover exactly the quotation catalogue and no internal data', () => {
    const values = quotationMergeValues(ctx);
    expect(Object.keys(values).sort()).toEqual([...MERGE_FIELDS.quotation].sort());
    expect(values['quotation.total']).toBe(
      formatMoney('4068000.00', 'USD', { numberSystems: DEFAULT_NUMBER_SYSTEMS }),
    );
    expect(values['quotation.payment_terms']).toBe('Net 30');
    expect(values['quotation.number']).toBe('QT-2082-0042 Rev 2');
    expect(values['issuer.tax_number']).toBe('609876543');
    expect(values['quotation.tax_summary']).toBe(
      `VAT 13%: ${formatMoney('468000.00', 'USD', { numberSystems: DEFAULT_NUMBER_SYSTEMS })}`,
    );
  });
});
