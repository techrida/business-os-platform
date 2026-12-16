import type { TaxReturnDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { vatReturnCsv } from './vat-return-csv';

const dto: TaxReturnDto = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'vat',
  fiscalPeriodId: '22222222-2222-4222-8222-222222222222',
  revision: 3,
  status: 'prepared',
  figures: {
    salesTaxableNpr: '1000.00',
    salesExemptNpr: '0.00',
    salesExportNpr: '0.00',
    outputVatNpr: '130.00',
    purchasesTaxableNpr: '900.00',
    purchasesExemptNpr: '0.00',
    importsTaxableNpr: '0.00',
    inputVatNpr: '117.00',
    creditNotesVatNpr: '0.00',
    debitNotesVatNpr: '0.00',
    broughtForwardNpr: '20.00',
    netPayableNpr: '0.00',
    carryForwardNpr: '7.00',
  },
  preparedBy: '44444444-4444-4444-8444-444444444444',
  preparedAt: '2026-11-20T00:00:00Z',
  filedOn: null,
  filedBy: null,
  filingReference: null,
  proofDocumentId: null,
  version: 2,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
  periodName: 'Kartik 2083',
  isExample: true,
  paidNpr: '0.00',
  filingEnabled: true,
  tieOut: null,
};

describe('W4 the CSV lists every figure and the review warning', () => {
  it('writes the warning, header, figures and revision', () => {
    const csv = vatReturnCsv(dto).replace(/^\uFEFF/, '');
    const rows = csv.split('\r\n').filter((line) => line !== '');
    expect(rows[0]).toBe('"Not reviewed by an accountant"');
    expect(rows[1]).toBe('"Item","Amount (NPR)"');
    expect(rows.at(-1)).toBe('"Revision","3"');
    const figureRows = rows.slice(2, -1);
    expect(figureRows).toHaveLength(14);
    expect(rows.map((r) => r.split(',')[0]).join('|')).toContain('"Credit carried forward"');
  });
});
