// The NPR split of an issued invoice over its posting components (P7 unit F07, section 8). Pure: no database.
// The VAT bucket uses the sales VAT register's exact bucket order, so the journal's VAT equals the register to the paisa.
import { Dec } from '@bos/money-rules';

import { allocateNprBuckets } from '../../invoices/invoice-vat-npr-allocation';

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
  const taxable = new Dec(input.taxable);
  const vat = new Dec(input.vat);
  const exempt = new Dec(input.exempt);
  const zeroRated = new Dec(input.zeroRated);
  const rate = new Dec(input.fxRate);
  const amountNpr = new Dec(input.amountNpr);

  const headerNet = taxable.plus(exempt).plus(zeroRated);
  const goodsNet = new Dec(input.goodsNet);
  const servicesNet = headerNet.minus(goodsNet);
  if (servicesNet.isNegative()) {
    throw new RangeError('invoice lines marked goods exceed the document net');
  }

  const vatBuckets = allocateNprBuckets([taxable, vat, exempt, zeroRated], rate, amountNpr);
  const vatNpr = vatBuckets[1]!;
  const netNpr = amountNpr.minus(vatNpr);

  const netBuckets = allocateNprBuckets([goodsNet, servicesNet], rate, netNpr);
  const goodsNpr = netBuckets[0]!;
  const servicesNpr = netBuckets[1]!;

  return { goodsNet, servicesNet, vat, goodsNpr, servicesNpr, vatNpr };
}
