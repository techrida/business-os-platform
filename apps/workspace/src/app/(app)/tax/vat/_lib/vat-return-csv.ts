import type { TaxReturnDto } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import { csvDocument } from '@/lib/csv';

export function vatReturnCsv(dto: TaxReturnDto): string {
  const f = dto.figures;
  const adjustments = new Dec(f.broughtForwardNpr).gt(0) ? `-${f.broughtForwardNpr}` : '0.00';
  const rows: (string | null)[][] = [
    ...(dto.isExample ? [['Not reviewed by an accountant']] : []),
    ['Item', 'Amount (NPR)'],
    ['Output VAT', f.outputVatNpr],
    ['Input VAT', f.inputVatNpr],
    ['Adjustments', adjustments],
    ['Amount payable', f.netPayableNpr],
    ...(new Dec(f.carryForwardNpr).gt(0)
      ? [['Credit carried forward', f.carryForwardNpr]]
      : []),
    ['Paid', dto.paidNpr],
    ['Taxable sales', f.salesTaxableNpr],
    ['Exempt sales', f.salesExemptNpr],
    ['Export sales', f.salesExportNpr],
    ['Taxable purchases', f.purchasesTaxableNpr],
    ['Exempt purchases', f.purchasesExemptNpr],
    ['Imports', f.importsTaxableNpr],
    ['VAT on credit notes', f.creditNotesVatNpr],
    ['VAT on debit notes', f.debitNotesVatNpr],
    ['Revision', String(dto.revision)],
  ];
  return csvDocument(rows);
}
