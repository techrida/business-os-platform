import 'server-only';

// Supply lane: customer and vendor portal to-do sources. Only Supply units edit this file.
import { getVendorOnboarding, listVendorPurchaseOrders } from '@/lib/api.vendor';

import type { PortalTodoSource } from './types';

/**
 * Purchase orders whose current version waits for the vendor's answer (unit S07). Only a vendor with full access can
 * answer, and only an open order (issued or partly received) takes one.
 */
const poToAnswer: PortalTodoSource = {
  id: 'supply.purchase-orders-to-acknowledge',
  audience: 'vendor',
  async load(session) {
    try {
      const { capability } = await getVendorOnboarding(session);
      if (capability !== 'full') return [];
      const orders = await listVendorPurchaseOrders(session);
      return orders
        .filter(
          (po) =>
            po.acknowledgementState === 'awaiting' &&
            (po.status === 'issued' || po.status === 'partially_received'),
        )
        .map((po) => ({
          id: po.id,
          title: `Purchase order ${po.number} needs your answer`,
          href: `/vendor/purchase-orders/${po.id}`,
          action: 'Acknowledge',
          dueOn: null,
        }));
    } catch {
      return [];
    }
  },
};

export const SUPPLY_PORTAL_TODOS: readonly PortalTodoSource[] = [poToAnswer];
