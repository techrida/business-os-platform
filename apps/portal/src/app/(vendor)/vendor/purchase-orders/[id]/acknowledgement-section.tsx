import type {
  PortalDisplay,
  VendorPortalCapability,
  VendorPortalPurchaseOrderView,
} from '@bos/contracts';

import { displayFormat } from '@/lib/display';

import { AcknowledgeForm } from './acknowledge-form';

/**
 * The vendor's answer to the version it is looking at (unit S07): what it answered, or the form while the order waits
 * for an answer. Only a vendor with full access answers, and only an order that is still open for it.
 */
export function AcknowledgementSection({
  view,
  capability,
  display,
  idempotencyKey,
  answered = false,
}: {
  view: VendorPortalPurchaseOrderView;
  capability: VendorPortalCapability | null;
  display: PortalDisplay;
  idempotencyKey: string;
  answered?: boolean;
}) {
  const a = view.acknowledgement;
  const { day } = displayFormat(display);
  return (
    <section aria-labelledby="po-ack-heading">
      <h2 id="po-ack-heading">Your answer</h2>
      {answered ? <p role="status">Thank you. Your answer was sent.</p> : null}
      {a.state === 'acknowledged' ? (
        <>
          <p>
            You acknowledged version {a.versionNo}
            {a.acknowledgedAt === null ? '' : ` on ${day(a.acknowledgedAt)}`}
          </p>
          {a.promisedOn === null ? null : <p>Promised delivery {day(a.promisedOn)}</p>}
        </>
      ) : a.state === 'cannot_fulfil' ? (
        <p>You answered that you cannot fulfil version {a.versionNo}</p>
      ) : (
        <>
          <p>
            {a.versionNo > 1 ? 'This order changed. Please answer again.' : 'Awaiting your answer'}
          </p>
          {capability === 'full' &&
          (view.status === 'issued' || view.status === 'partially_received') ? (
            <AcknowledgeForm
              purchaseOrderId={view.id}
              // The version whose terms this page shows: if a newer one was issued after the read, the API
              // refuses it as superseded instead of recording an answer to terms the vendor has not seen.
              versionNo={view.version}
              idempotencyKey={idempotencyKey}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
