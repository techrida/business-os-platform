// Pure rules of the purchase order acknowledgement (unit S07): which statuses take an answer, the messages, the
// dedupe keys of the bell notices and emails, and the vendor's copy of the staff view.
import type {
  PoAcknowledgementState,
  PoAcknowledgementView,
  PoStatus,
  VendorPortalPoAcknowledgement,
} from '@bos/contracts';

/** A PO in these statuses takes an answer; amendment_pending keeps the last issued version answerable. */
export const ACKNOWLEDGEABLE_PO_STATUSES: readonly PoStatus[] = [
  'issued',
  'partially_received',
  'amendment_pending',
];
/** The reminder job looks only at these: an order waiting for an amendment is not chased. */
export const REMINDABLE_PO_STATUSES: readonly PoStatus[] = ['issued', 'partially_received'];

export const PO_ACK_OWNER_TYPE = 'purchase_order_acknowledgement';

export const VERSION_SUPERSEDED_MESSAGE =
  'This purchase order version is no longer the current one';
export const ALREADY_ANSWERED_MESSAGE = 'This purchase order version has already been answered.';
export const NOT_ANSWERABLE_MESSAGE = 'This purchase order can no longer be answered.';
export const PROOF_MISSING_MESSAGE = "Add a proof file of the vendor's answer, then try again.";
export const PROOF_NOT_CLEAN_MESSAGE =
  'The proof file is still being checked. Try again in a moment.';

export const reminderDedupeKey = (poId: string, versionNo: number): string =>
  `purchase_order:${poId}:ack_reminder:${versionNo}`;
export const reminderEmailDedupeKey = (
  poId: string,
  versionNo: number,
  recipient: string,
): string => `purchase_order:${poId}:ack_reminder_email:${versionNo}:${recipient}`;
export const cannotFulfilDedupeKey = (poId: string, versionNo: number): string =>
  `purchase_order:${poId}:cannot_fulfil:${versionNo}`;

/** The vendor's copy of the staff view. */
export function toVendorAcknowledgement(
  view: PoAcknowledgementView,
): VendorPortalPoAcknowledgement {
  return {
    versionNo: view.versionNo,
    state: view.state,
    promisedOn: view.promisedOn,
    acknowledgedAt: view.acknowledgedAt,
  };
}

/** Is the version due a reminder at `now`, `days` after it was issued at `issuedAt`? */
export function reminderDue(issuedAt: Date, days: number, now: Date): boolean {
  return now.getTime() - issuedAt.getTime() >= days * 24 * 60 * 60_000;
}

/** The state of a version from its row, or awaiting with none. */
export function stateOf(
  row: { decision: 'acknowledged' | 'cannot_fulfil' } | undefined,
): PoAcknowledgementState {
  return row === undefined ? 'awaiting' : row.decision;
}
