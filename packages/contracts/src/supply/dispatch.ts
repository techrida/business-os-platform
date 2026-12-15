// Supply contracts of this area (P7). Filled by the Supply unit that owns it.
// Dispatch and acknowledgement bodies of a delivery order (P7 unit S29; names/supply/api.md 3.14). The view is S28's
// DeliveryOrderViewSchema (deliveries.ts); the hold read answers Commercial's DeliveryGateStatusSchema (delivery-gate.ts).
import { z } from 'zod';

const ver = z.number().int().min(1);

export const DispatchDeliveryOrderBodySchema = z.strictObject({
  /** The day the goods leave (Kathmandu date). Not after today: the stock ledger answers 422 stock_date_in_future. */
  dispatchedOn: z.iso.date(),
  carrierNote: z.string().trim().min(1).max(500).optional(),
  expectedVersion: ver,
});
export type DispatchDeliveryOrderBody = z.infer<typeof DispatchDeliveryOrderBodySchema>;

export const AcknowledgeDeliveryOrderBodySchema = z.strictObject({
  /** A document of owner type `delivery_order` on this delivery order, uploaded by a person (the signed note). */
  receivedByName: z.string().trim().min(1).max(120),
  ackDocumentId: z.guid(),
  expectedVersion: ver,
});
export type AcknowledgeDeliveryOrderBody = z.infer<typeof AcknowledgeDeliveryOrderBodySchema>;
