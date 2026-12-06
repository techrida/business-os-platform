// The order's billing mode next to its status (P7 C22). A fixed-schedule order shows no badge, as before.
import type { SalesOrderBillingMode } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { BILLING_MODE_LABEL } from '@/lib/billing-mode-label';

export function BillingModeBadge({ mode }: { mode: SalesOrderBillingMode }) {
  if (mode === 'schedule') return null;
  return <Badge tone="info">{BILLING_MODE_LABEL[mode]}</Badge>;
}
