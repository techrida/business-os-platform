import type { VatReturnFigures } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import type { BillLineInput } from '../../gl/loaders/bill-npr';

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
export function vatReturnFigures(_input: {
  sales: readonly VatSalesDoc[];
  purchases: readonly VatPurchaseDoc[];
  broughtForwardNpr: string;
}): VatReturnFigures {
  throw new Error('not implemented');
}
/** Hands `amount` out to `dues` in order; a due of zero or less gets '0.00'; what is left over is dropped. */
export function allocateFifo(_amount: string, _dues: readonly string[]): string[] {
  throw new Error('not implemented');
}
