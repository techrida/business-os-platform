// The one tax code of a T&M order (P7 C23): the billable-time read prices its total with it, and T&M drafting taxes
// the invoice with it. An order with several codes is refused with 422 `tax_code_required` (pickTaxRow).
import { salesOrderTaxSummary, scoped } from '@bos/db';
import { type TaxCode } from '@bos/money-rules';
import { eq } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { loadTaxCodePeriods } from '../../quotations/pricing/tax-codes.resolver';
import { pickTaxRow } from '../cr-amendment';

export interface OrderTax {
  taxCodeId: string;
  taxCode: TaxCode;
}

/** The order's single tax row and its code. Throws what `pickTaxRow` throws when the order has several. */
export async function loadOrderTax(
  tx: DbTransaction,
  scope: TxScope,
  orderId: string,
): Promise<OrderTax> {
  const rows = await tx
    .select()
    .from(salesOrderTaxSummary)
    .where(
      scoped(scope).where(salesOrderTaxSummary, eq(salesOrderTaxSummary.salesOrderId, orderId)),
    );
  const row = pickTaxRow(rows, undefined);
  const periods = await loadTaxCodePeriods(tx, scope.tenantId, [row.taxCodeId]);
  const period = periods.find((p) => p.id === row.taxCodeId);
  if (period === undefined) throw new Error(`tax code ${row.taxCodeId} has no period row`);
  return {
    taxCodeId: row.taxCodeId,
    taxCode: {
      code: period.code,
      kind: period.kind,
      rateBp: period.rateBp,
      creditable: period.creditable,
      effectiveFrom: period.effectiveFrom,
      effectiveTo: period.effectiveTo,
    },
  };
}
