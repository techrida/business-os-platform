import type { DeliveryHoldState, DeliveryGateStatus } from '@bos/contracts';

/** The value stored in delivery_orders.hold_state at dispatch (names/supply/api.md:522). */
export function holdStateFromGate(status: DeliveryGateStatus): DeliveryHoldState {
  if (status.held) throw new Error('holdStateFromGate: a held order cannot be dispatched');
  switch (status.kind) {
    case 'manual':
      return 'override';
    case 'advance_paid':
      return 'advance_paid';
    case 'credit_terms':
      return 'credit_terms';
    case null:
      return 'no_advance';
  }
}

/** The customer's warranty end: dispatch day plus whole months, clamped to the target month's last day. */
export function warrantyEnd(dispatchedOn: string, months: number | null): string | null {
  if (months === null || months <= 0) return null;
  const [year, month, day] = dispatchedOn.split('-').map(Number);
  const total = (month! - 1) + months;
  const targetYear = year! + Math.floor(total / 12);
  const targetMonth = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(day!, lastDay);
  const pad2 = (value: number) => String(value).padStart(2, '0');
  return `${targetYear}-${pad2(targetMonth)}-${pad2(targetDay)}`;
}
