import {
  billingScheduleLines,
  deliveryOrderLines,
  deliveryOrders,
  projectMilestones,
  salesOrderLines,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, asc, eq, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../../platform/db/tx';

/** The order's delivery schedule line to mark billable once every goods line has been delivered. */
export async function deliveryLineToBill(
  tx: DbTransaction,
  scope: TxScope,
  salesOrderId: string,
): Promise<number | null> {
  const goods = await tx
    .select({ id: salesOrderLines.id, quantity: salesOrderLines.quantity })
    .from(salesOrderLines)
    .where(
      scoped(scope).where(
        salesOrderLines,
        and(
          eq(salesOrderLines.salesOrderId, salesOrderId),
          eq(salesOrderLines.supplyKind, 'goods'),
        ),
      ),
    );
  if (goods.length === 0) return null;

  const deliveredRows = await tx
    .select({
      salesOrderLineId: deliveryOrderLines.salesOrderLineId,
      quantity: sql<string>`sum(${deliveryOrderLines.quantity})`,
    })
    .from(deliveryOrderLines)
    .innerJoin(
      deliveryOrders,
      and(
        eq(deliveryOrders.tenantId, deliveryOrderLines.tenantId),
        eq(deliveryOrders.organizationId, deliveryOrderLines.organizationId),
        eq(deliveryOrders.id, deliveryOrderLines.deliveryOrderId),
      ),
    )
    .where(
      scoped(scope).where(
        deliveryOrderLines,
        and(eq(deliveryOrders.salesOrderId, salesOrderId), eq(deliveryOrders.status, 'delivered')),
      ),
    )
    .groupBy(deliveryOrderLines.salesOrderLineId);
  const delivered = new Map(deliveredRows.map((row) => [row.salesOrderLineId, row.quantity]));
  if (goods.some((line) => new Dec(delivered.get(line.id) ?? '0').lt(line.quantity))) return null;

  const [schedule] = await tx
    .select({ seq: billingScheduleLines.seq })
    .from(billingScheduleLines)
    .where(
      scoped(scope).where(
        billingScheduleLines,
        and(
          eq(billingScheduleLines.salesOrderId, salesOrderId),
          eq(billingScheduleLines.trigger, 'delivery'),
          eq(billingScheduleLines.status, 'planned'),
        ),
      ),
    )
    .orderBy(asc(billingScheduleLines.seq))
    .limit(1);
  if (!schedule) return null;

  const [milestone] = await tx
    .select({ id: projectMilestones.id })
    .from(projectMilestones)
    .where(
      scoped(scope).where(
        projectMilestones,
        and(
          eq(projectMilestones.salesOrderId, salesOrderId),
          eq(projectMilestones.salesOrderScheduleLineSeq, schedule.seq),
        ),
      ),
    )
    .limit(1);
  return milestone ? null : schedule.seq;
}
