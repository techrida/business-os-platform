// The NPR split of a vendor bill's lines over its posting components (P7 unit F07, section 8). Pure: no database.
// Creditable VAT goes to input VAT and every other VAT to the expense line; the NPR split nets to the payable.
import { Dec } from '@bos/money-rules';

export interface BillLineInput {
  lineId: string;
  accountId: string | null;
  projectId: string | null;
  costCenterId: string | null;
  taxCodeId: string;
  withholdingCodeId: string | null;
  net: string; // vendor_bill_lines.net_amount
  vat: string; // vendor_bill_lines.vat_amount
  creditable: boolean; // tax_codes.creditable of the line's code
  tds: string; // vendor_bill_lines.tds_amount
}

export interface BillLineAmounts {
  line: BillLineInput;
  expense: Dec;
  expenseNpr: Dec; // net, plus the VAT when the code is not creditable
  vatInput: Dec;
  vatInputNpr: Dec; // the VAT when the code is creditable, else 0
  tds: Dec;
  tdsNpr: Dec;
}

export function billComponentAmounts(input: {
  currency: 'NPR' | 'INR' | 'USD';
  fxRate: string; // vendor_bills.fx_rate
  payableTotalNpr: string; // vendor_bills.payable_total_npr
  tdsTotal: string; // vendor_bills.tds_total
  lines: readonly BillLineInput[]; // in line_no order
}): BillLineAmounts[] {
  void input;
  throw new Error('not implemented');
}
