import type { VatReturnFigures } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import { billComponentAmounts, type BillLineInput } from '../../gl/loaders/bill-npr';
import { allocateNprBuckets } from '../../invoices/invoice-vat-npr-allocation';

export interface VatSalesDoc {
  kind: 'tax_invoice' | 'credit_note' | 'debit_note';
  taxable: string;
  vat: string;
  exempt: string;
  zeroRated: string; // the frozen header amounts, stored positive
  fxRate: string;
  amountNpr: string; // frozen at issue
}
export interface VatPurchaseDoc {
  kind: 'bill' | 'vendor_credit_note';
  currency: 'NPR' | 'INR' | 'USD';
  fxRate: string;
  payableTotalNpr: string;
  tdsTotal: string;
  lines: readonly BillLineInput[];
}
export const ZERO_VAT_FIGURES: VatReturnFigures = {
  salesTaxableNpr: '0.00',
  salesExemptNpr: '0.00',
  salesExportNpr: '0.00',
  outputVatNpr: '0.00',
  purchasesTaxableNpr: '0.00',
  purchasesExemptNpr: '0.00',
  importsTaxableNpr: '0.00',
  inputVatNpr: '0.00',
  creditNotesVatNpr: '0.00',
  debitNotesVatNpr: '0.00',
  broughtForwardNpr: '0.00',
  netPayableNpr: '0.00',
  carryForwardNpr: '0.00',
};
export function vatReturnFigures(input: {
  sales: readonly VatSalesDoc[];
  purchases: readonly VatPurchaseDoc[];
  broughtForwardNpr: string;
}): VatReturnFigures {
  let salesTaxable = new Dec(0);
  let outputVat = new Dec(0);
  let salesExempt = new Dec(0);
  let salesExport = new Dec(0);
  let creditNotesVat = new Dec(0);
  let debitNotesVat = new Dec(0);
  for (const doc of input.sales) {
    const sign = doc.kind === 'credit_note' ? -1 : 1;
    const [t, v, e, z] = allocateNprBuckets(
      [doc.taxable, doc.vat, doc.exempt, doc.zeroRated].map((x) => new Dec(x)),
      new Dec(doc.fxRate),
      new Dec(doc.amountNpr),
    ) as [Dec, Dec, Dec, Dec];
    salesTaxable = salesTaxable.plus(t.times(sign));
    outputVat = outputVat.plus(v.times(sign));
    salesExempt = salesExempt.plus(e.times(sign));
    salesExport = salesExport.plus(z.times(sign));
    if (doc.kind === 'credit_note') creditNotesVat = creditNotesVat.plus(v);
    if (doc.kind === 'debit_note') debitNotesVat = debitNotesVat.plus(v);
  }
  let purchasesTaxable = new Dec(0);
  let purchasesExempt = new Dec(0);
  let inputVat = new Dec(0);
  for (const doc of input.purchases) {
    const sign = doc.kind === 'vendor_credit_note' ? -1 : 1;
    const amounts = billComponentAmounts({
      currency: doc.currency,
      fxRate: doc.fxRate,
      payableTotalNpr: doc.payableTotalNpr,
      tdsTotal: doc.tdsTotal,
      lines: doc.lines,
    });
    for (const a of amounts) {
      if (a.line.creditable) {
        purchasesTaxable = purchasesTaxable.plus(a.expenseNpr.times(sign));
        inputVat = inputVat.plus(a.vatInputNpr.times(sign));
      } else {
        purchasesExempt = purchasesExempt.plus(a.expenseNpr.times(sign));
      }
    }
  }
  const bf = new Dec(input.broughtForwardNpr);
  const net = outputVat.minus(inputVat).minus(bf);
  const netPayable = net.gt(0) ? net : new Dec(0);
  const carryForward = net.lt(0) ? net.negated() : new Dec(0);
  return {
    salesTaxableNpr: salesTaxable.toFixed(2),
    salesExemptNpr: salesExempt.toFixed(2),
    salesExportNpr: salesExport.toFixed(2),
    outputVatNpr: outputVat.toFixed(2),
    purchasesTaxableNpr: purchasesTaxable.toFixed(2),
    purchasesExemptNpr: purchasesExempt.toFixed(2),
    importsTaxableNpr: '0.00',
    inputVatNpr: inputVat.toFixed(2),
    creditNotesVatNpr: creditNotesVat.toFixed(2),
    debitNotesVatNpr: debitNotesVat.toFixed(2),
    broughtForwardNpr: bf.toFixed(2),
    netPayableNpr: netPayable.toFixed(2),
    carryForwardNpr: carryForward.toFixed(2),
  };
}
/** Hands `amount` out to `dues` in order; a due of zero or less gets '0.00'; what is left over is dropped. */
export function allocateFifo(amount: string, dues: readonly string[]): string[] {
  let left = new Dec(amount);
  const out: string[] = [];
  for (const due of dues) {
    const d = new Dec(due);
    if (d.lte(0) || left.lte(0)) {
      out.push('0.00');
      continue;
    }
    const take = Dec.min(left, d);
    out.push(take.toFixed(2));
    left = left.minus(take);
  }
  return out;
}
