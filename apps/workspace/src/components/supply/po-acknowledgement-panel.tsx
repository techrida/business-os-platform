import { randomUUID } from 'node:crypto';

import type { PoAcknowledgementView } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getPoAcknowledgement } from '@/lib/api-po-acknowledgement';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';

import { RecordAcknowledgementDialog } from './record-acknowledgement-dialog';

const TITLE = 'Vendor acknowledgement';

/** Who answered: the vendor's user, or the staff member who recorded it for the vendor. */
function answeredBy(view: PoAcknowledgementView): string {
  if (view.acknowledgedByName !== null) return view.acknowledgedByName;
  return `${view.recordedByStaffName ?? ''} (recorded for the vendor)`;
}

/**
 * The vendor's answer to the current version of a purchase order (unit S07), for the PO page: awaiting, acknowledged
 * (who, which version, when) or cannot fulfil (with the note). Issuers can record the answer for the vendor.
 */
export async function PoAcknowledgementPanel({
  purchaseOrderId,
  can,
  answerable,
}: {
  purchaseOrderId: string;
  can: (permission: string) => boolean;
  /** The order still takes an answer (issued, partially received, amendment pending); closed and cancelled do not. */
  answerable: boolean;
}) {
  const session = await requireStaffSession(`/procurement/orders/${purchaseOrderId}`);

  let view: PoAcknowledgementView;
  try {
    view = await getPoAcknowledgement(session, purchaseOrderId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    return (
      <Panel title={TITLE}>
        <Alert tone="error">We could not load the vendor&apos;s answer. Reload the page.</Alert>
      </Panel>
    );
  }
  // A draft order has no version to answer.
  if (view.versionNo === 0) return null;
  const at = view.acknowledgedAt === null ? '' : when(view.acknowledgedAt, 'date');

  return (
    <Panel title={TITLE}>
      {view.state === 'awaiting' ? (
        <>
          <p>
            <Badge tone="warning">Awaiting acknowledgement</Badge>
          </p>
          {view.reminderSentAt === null ? null : (
            <p>
              <small>Reminder sent on {when(view.reminderSentAt, 'date')}</small>
            </p>
          )}
          {answerable && can('procurement.po.issue') ? (
            <RecordAcknowledgementDialog
              purchaseOrderId={purchaseOrderId}
              versionNo={view.versionNo}
              idempotencyKey={randomUUID()}
            />
          ) : null}
        </>
      ) : view.state === 'acknowledged' ? (
        <>
          <p>
            <Badge tone="success">Acknowledged</Badge>
          </p>
          <p>
            Acknowledged v{view.versionNo} by {answeredBy(view)} on {at}
          </p>
          {view.promisedOn === null ? null : (
            <p>Promised delivery {when(view.promisedOn, 'date')}</p>
          )}
          {view.note === null ? null : <p>{view.note}</p>}
        </>
      ) : (
        <>
          <p>
            <Badge tone="error">Cannot fulfil</Badge>
          </p>
          <p>Cannot fulfil: {view.note}</p>
          <p>
            v{view.versionNo}, {answeredBy(view)}, {at}
          </p>
        </>
      )}
    </Panel>
  );
}
