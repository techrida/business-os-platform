import type { DeliveryGateStatus, DeliveryHoldState } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';

import { HOLD_BODY, HOLD_TITLE, liveHoldReason, storedHoldReason } from '../../_lib/hold-text';

export function HoldPanel({
  salesOrderId,
  live,
  releasedByName,
  stored,
}: {
  salesOrderId: string;
  live: DeliveryGateStatus | null;
  releasedByName: string | null;
  stored: DeliveryHoldState | null;
}) {
  return (
    <Panel title="Delivery hold">
      {stored !== null ? (
        <p>No hold · {storedHoldReason(stored)}</p>
      ) : live === null ? (
        <Alert tone="warning">The hold could not be checked. Reload to try again.</Alert>
      ) : live.held ? (
        <Alert tone="warning" title={HOLD_TITLE}>
          {HOLD_BODY} <Link href={`/sales-orders/${salesOrderId}`}>Open the sales order</Link>
        </Alert>
      ) : (
        <p>No hold · {liveHoldReason(live, releasedByName)}</p>
      )}
    </Panel>
  );
}
