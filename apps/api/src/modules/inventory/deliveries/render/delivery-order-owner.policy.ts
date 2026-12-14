// The owner policy of a delivery order: a person may add the signed note while dispatched, and the render job may add
// the generated delivery note while dispatched or delivered. Both files share owner type `delivery_order`.
import { deliveryOrders } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { DeliveryOrderStatus } from '@bos/contracts';
import type { ResourceRef } from '../../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import {
  type Actor,
  READ_ONLY,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../../platform/documents/documents.ports';

export const DELIVERY_ORDER_OWNER_TYPE = 'delivery_order';
/** The job name (after `system:`) that may add the rendered note. */
export const DELIVERY_NOTE_RENDER_JOB_PREFIX = 'delivery-order-render';

export interface DeliveryOrderOwnerHead {
  tenantId: string;
  organizationId: string;
  customerPartyId: string;
  status: DeliveryOrderStatus;
}

export type DeliveryOrderHeadLoader = (
  scope: TxScope,
  id: string,
  tx?: DbTransaction,
  lock?: boolean,
) => Promise<DeliveryOrderOwnerHead | undefined>;

export class DeliveryOrderOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = DELIVERY_ORDER_OWNER_TYPE;
  readonly uploadPermission = 'inventory.delivery.acknowledge' as const;
  readonly readPermission = 'inventory.stock.read' as const;

  constructor(private readonly load: DeliveryOrderHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    return {
      tenantId: head.tenantId,
      organizationId: head.organizationId,
      ownerUserId: null,
      customerPartyId: head.customerPartyId,
      sodUserIds: [],
    };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx, true);
    return head?.status === 'dispatched';
  }

  async allowsSystemActor(
    scope: TxScope,
    ownerId: string,
    actor: Pick<Actor, 'kind' | 'id'>,
    tx?: DbTransaction,
  ): Promise<boolean> {
    if (actor.kind !== 'system' || actor.id !== `system:${DELIVERY_NOTE_RENDER_JOB_PREFIX}`) {
      return false;
    }
    const head = await this.load(scope, ownerId, tx);
    return head?.status === 'dispatched' || head?.status === 'delivered';
  }
}

/** Reads on the caller's transaction, else in its own READ_ONLY transaction under the table's tenant RLS. */
export function drizzleDeliveryOrderHeadLoader(db: Db): DeliveryOrderHeadLoader {
  const read = async (
    scope: TxScope,
    id: string,
    tx: DbTransaction,
    lock: boolean,
  ): Promise<DeliveryOrderOwnerHead | undefined> => {
    const query = tx
      .select({
        tenantId: deliveryOrders.tenantId,
        organizationId: deliveryOrders.organizationId,
        customerPartyId: deliveryOrders.customerPartyId,
        status: deliveryOrders.status,
      })
      .from(deliveryOrders)
      .where(
        and(
          eq(deliveryOrders.tenantId, scope.tenantId),
          eq(deliveryOrders.organizationId, scope.organizationId),
          eq(deliveryOrders.id, id),
        ),
      )
      .limit(1);
    const [row] = lock ? await query.for('share') : await query;
    if (row === undefined || row.customerPartyId === null) return undefined;
    return { ...row, customerPartyId: row.customerPartyId };
  };

  return (scope, id, tx, lock = false) =>
    tx !== undefined
      ? read(scope, id, tx, lock)
      : withTx(
          db,
          scope,
          systemActor('delivery-order-read'),
          (t) => read(scope, id, t, false),
          READ_ONLY,
        );
}
