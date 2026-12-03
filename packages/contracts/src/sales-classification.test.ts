import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { CreateManualInvoiceBodySchema, CreateProformaBodySchema } from './invoicing.js';
import { CreateQuotationBodySchema } from './quotations.js';
import { HsCodeInputSchema, formatHsCode } from './sales-classification.js';
import { SETTINGS, SETTING_DEFAULTS } from './settings.js';

it('normalizes HS input and validates root document classification', () => {
  for (const input of ['8471.30.00', '84713000'])
    expect(HsCodeInputSchema.parse(input)).toBe('84713000');
  expect(formatHsCode('84713000')).toBe('8471.30.00');
  for (const input of ['123', '12345678901', '12-345'])
    expect(HsCodeInputSchema.safeParse(input).success).toBe(false);
  expect(HsCodeInputSchema.parse('1234 5.67890')).toBe('1234567890');
  expect(formatHsCode('1234567890')).toBe('1234.56.78.90');
  const body = {
    currency: 'NPR',
    lines: [
      { description: 'Desk', uom: 'pcs', quantity: '1', unitPrice: '1', taxCodeId: randomUUID() },
    ],
  };
  const invoice = { ...body, customerId: randomUUID() };
  const quote = {
    ...body,
    opportunityId: randomUUID(),
    issueDate: '2026-10-01',
    validUntil: '2026-10-20',
  };
  for (const [schema, input] of [
    [CreateManualInvoiceBodySchema, { ...invoice, manualReason: 'Sale' }],
    [CreateQuotationBodySchema, quote],
    [CreateProformaBodySchema, invoice],
  ] as const) {
    expect(schema.parse(input)).not.toHaveProperty('supplyType');
    expect(schema.parse({ ...input, supplyType: 'goods' }).supplyType).toBe('goods');
  }
  expect(
    CreateProformaBodySchema.safeParse({ ...invoice, salesOrderId: randomUUID() }).success,
  ).toBe(true);
  expect(SETTINGS['tax.hs_code'].parse(SETTING_DEFAULTS['tax.hs_code'])).toEqual({
    mode: 'optional',
  });
});
