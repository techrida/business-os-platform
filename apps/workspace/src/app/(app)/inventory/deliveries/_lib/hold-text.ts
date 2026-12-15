import type { DeliveryGateStatus, DeliveryHoldState } from '@bos/contracts';

export const HOLD_TITLE = 'This order is on hold';
export const HOLD_BODY =
  'The advance invoice is not fully paid. Finance can release it up to the limit; above it Management can.';

export function liveHoldReason(status: DeliveryGateStatus, releasedByName: string | null): string {
  switch (status.kind) {
    case 'advance_paid':
      return 'Advance paid';
    case 'credit_terms':
      return 'Credit terms';
    case 'manual':
      return releasedByName === null ? 'Released' : `Released by ${releasedByName}`;
    case null:
      return 'No advance needed';
  }
}

export function storedHoldReason(state: DeliveryHoldState): string {
  switch (state) {
    case 'advance_paid':
      return 'Advance paid';
    case 'override':
      return 'Released';
    case 'credit_terms':
      return 'Credit terms';
    case 'no_advance':
      return 'No advance needed';
  }
}
