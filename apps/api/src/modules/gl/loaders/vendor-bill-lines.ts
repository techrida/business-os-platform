import { scoped, taxCodes, vendorBillLines } from '@bos/db';
import { and, asc, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { billComponentAmounts, type BillLineAmounts } from './bill-npr';

export async function loadBillComponentAmounts(
  tx: DbTransaction,
  scope: TxScope,
  bill: {
    id: string;
    currency: 'NPR' | 'INR' | 'USD';
    fxRate: string;
    payableTotalNpr: string;
    tdsTotal: string;
  },
): Promise<BillLineAmounts[]> {
  const lines = await tx
    .select({
      lineId: vendorBillLines.id,
      accountId: vendorBillLines.accountId,
      projectId: vendorBillLines.projectId,
      costCenterId: vendorBillLines.costCenterId,
      taxCodeId: vendorBillLines.taxCodeId,
      withholdingCodeId: vendorBillLines.withholdingCodeId,
      net: vendorBillLines.netAmount,
      vat: vendorBillLines.vatAmount,
      tds: vendorBillLines.tdsAmount,
      creditable: taxCodes.creditable,
    })
    .from(vendorBillLines)
    .innerJoin(
      taxCodes,
      and(
        eq(taxCodes.tenantId, vendorBillLines.tenantId),
        eq(taxCodes.id, vendorBillLines.taxCodeId),
      ),
    )
    .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.id)))
    .orderBy(asc(vendorBillLines.lineNo));
  return billComponentAmounts({
    currency: bill.currency,
    fxRate: bill.fxRate,
    payableTotalNpr: bill.payableTotalNpr,
    tdsTotal: bill.tdsTotal,
    lines,
  });
}
