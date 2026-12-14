import 'reflect-metadata';
// eslint-disable-next-line no-restricted-imports -- The F23-local integration fixture needs the same pg pool adapter as F07's harness.
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import { scoped, vendorBillLines, vendorBills } from '@bos/db';
import { Dec, moneyToString } from '@bos/money-rules';
import { and, eq } from 'drizzle-orm';
import { withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type World } from '../../gl/loaders/test/harness';
/** F23's wrapper keeps its bill fixture local; the shared F07 harness remains unchanged. */
export async function createAssetsHarness() {
  const harness = await createLoaderHarness(nodeDrizzle);

  async function billLine(w: World, quantity: string) {
    const approved = await harness.approveBill(w, {
      invoiceDate: '2026-04-14',
      lines: [{ net: '100.00', vat: '0.00' }],
    });

    return withTx(harness.db, w.scope, w.user, async (tx) => {
      const [before] = await tx
        .select({ id: vendorBillLines.id, netAmount: vendorBillLines.netAmount })
        .from(vendorBillLines)
        .where(
          and(
            eq(vendorBillLines.tenantId, w.scope.tenantId),
            eq(vendorBillLines.organizationId, w.scope.organizationId),
            eq(vendorBillLines.vendorBillId, approved.billId),
          ),
        )
        .limit(1);
      if (!before) throw new Error('F23 bill fixture did not return a bill line');

      const [line] = await tx
        .update(vendorBillLines)
        .set({ quantity, unitPrice: moneyToString(new Dec(before.netAmount).div(quantity)) })
        .where(
          and(
            eq(vendorBillLines.tenantId, w.scope.tenantId),
            eq(vendorBillLines.organizationId, w.scope.organizationId),
            eq(vendorBillLines.id, before.id),
          ),
        )
        .returning({ id: vendorBillLines.id, quantity: vendorBillLines.quantity });
      const [bill] = await tx
        .select({ id: vendorBills.id, number: vendorBills.number })
        .from(vendorBills)
        .where(scoped(w.scope).where(vendorBills, eq(vendorBills.id, approved.billId)))
        .limit(1);

      if (!line || !bill?.number) {
        throw new Error('F23 bill fixture did not return a bill line and bill number');
      }
      return { id: line.id, billId: bill.id, billNumber: bill.number, quantity: line.quantity };
    });
  }

  return { ...harness, billLine };
}

export type AssetsHarness = Awaited<ReturnType<typeof createAssetsHarness>>;
