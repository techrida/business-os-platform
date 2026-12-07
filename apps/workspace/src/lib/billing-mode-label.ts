// What each sales order billing mode is called on screen (P7 C22). A plain module so a server component (the order
// page badge) and the client builder select read the same map.
import type { SalesOrderBillingMode } from '@bos/contracts';

export const BILLING_MODE_LABEL: Record<SalesOrderBillingMode, string> = {
  schedule: 'Fixed schedule',
  time_material: 'Time and materials',
  recurring: 'Recurring',
};
