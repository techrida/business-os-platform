import type { Permission } from '@bos/contracts';
import type { salesOrders } from '@bos/db';

import { can } from '../../platform/authz/can';
import type { Decision, Principal } from '../../platform/authz/principal';

/** An order and the owner of the quotation it was confirmed from: the two people `own` reaches it through. */
type OrderOwners = Pick<
  typeof salesOrders.$inferSelect,
  'tenantId' | 'organizationId' | 'createdBy'
> & {
  quotationOwnerUserId: string | null;
};

/**
 * The record twin of `readWhere`: `action` on the order is allowed when it reaches the order as the person who
 * confirmed it or as the quotation's owner. `all` passes on the first check; the denial reported is the first one.
 */
export function canOnOrder(p: Principal, action: Permission, o: OrderOwners): Decision {
  const asOwner = (ownerUserId: string | null) =>
    can(p, action, { tenantId: o.tenantId, organizationId: o.organizationId, ownerUserId });
  const byCreator = asOwner(o.createdBy);
  if (byCreator.allowed) return byCreator;
  const byQuotation = asOwner(o.quotationOwnerUserId);
  return byQuotation.allowed ? byQuotation : byCreator;
}
