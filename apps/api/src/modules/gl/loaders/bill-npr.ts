// The NPR split of a vendor bill's lines over its posting components (P7 unit F07, section 8). Pure: no database.
// Creditable VAT goes to input VAT and every other VAT to the expense line; the NPR split nets to the payable.
import { Dec, toNpr } from '@bos/money-rules';

import { allocateNprBuckets } from '../../invoices/invoice-vat-npr-allocation';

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
  const rows = input.lines.map((line) => {
    const net = new Dec(line.net);
    const vat = new Dec(line.vat);
    return {
      line,
      expense: line.creditable ? net : net.plus(vat),
      vatInput: line.creditable ? vat : new Dec(0),
      tds: new Dec(line.tds),
    };
  });

  if (input.currency === 'NPR') {
    return rows.map((row) => ({
      line: row.line,
      expense: row.expense,
      expenseNpr: row.expense,
      vatInput: row.vatInput,
      vatInputNpr: row.vatInput,
      tds: row.tds,
      tdsNpr: row.tds,
    }));
  }

  const rate = new Dec(input.fxRate);
  const tdsTotalNpr = toNpr(new Dec(input.tdsTotal), input.currency, input.fxRate);
  const tdsNprs = allocateNprBuckets(
    rows.map((row) => row.tds),
    rate,
    tdsTotalNpr,
  );

  const grossNpr = new Dec(input.payableTotalNpr).plus(tdsTotalNpr);
  const grossNprs = allocateNprBuckets(
    rows.flatMap((row) => [row.expense, row.vatInput]),
    rate,
    grossNpr,
  );

  return rows.map((row, i) => ({
    line: row.line,
    expense: row.expense,
    expenseNpr: grossNprs[2 * i]!,
    vatInput: row.vatInput,
    vatInputNpr: grossNprs[2 * i + 1]!,
    tds: row.tds,
    tdsNpr: tdsNprs[i]!,
  }));
}
