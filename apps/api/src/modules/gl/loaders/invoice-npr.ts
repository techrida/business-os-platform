// The NPR split of an issued invoice over its posting components (P7 unit F07, section 8). Pure: no database.
// The VAT bucket uses the sales VAT register's exact bucket order, so the journal's VAT equals the register to the paisa.
import { Dec } from '@bos/money-rules';

export interface InvoiceAmountsInput {
  taxable: string; // invoices.taxable_vat_amount
  vat: string; // invoices.tax_amount
  exempt: string; // invoices.exempt_amount
  zeroRated: string; // invoices.zero_rated_amount
  fxRate: string; // invoices.fx_rate (frozen at issue)
  amountNpr: string; // invoices.amount_npr (frozen at issue)
  goodsNet: string; // sum of invoice_lines.taxable where supply_kind = 'goods'
}

export interface InvoiceAmounts {
  goodsNet: Dec;
  servicesNet: Dec;
  vat: Dec;
  goodsNpr: Dec;
  servicesNpr: Dec;
  vatNpr: Dec;
}

export function invoiceComponentAmounts(input: InvoiceAmountsInput): InvoiceAmounts {
  void input;
  throw new Error('not implemented');
}
