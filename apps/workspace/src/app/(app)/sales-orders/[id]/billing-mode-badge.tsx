// The order's billing mode next to its status (P7 C22). A fixed-schedule order shows no badge, as before.
import type { SalesOrderBillingMode } from '@bos/contracts';

import { BILLING_MODE_LABEL } from '@/components/p2/quote-builder/billing-mode-select';
import { Badge } from '@/components/ui/badge';

export function BillingModeBadge({ mode }: { mode: SalesOrderBillingMode }) {
  if (mode === 'schedule') return null;
  return <Badge tone="info">{BILLING_MODE_LABEL[mode]}</Badge>;
}
