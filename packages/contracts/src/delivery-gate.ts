// The delivery gate's answer (P7 C27, names/commercial/api.md 3.10): may this sales order's goods leave now, and why.
// Supply reads it for its screens and stores the kind on the delivery order at dispatch (holdStateFromGate, S29).
import { z } from 'zod';

const isoDateTime = z.iso.datetime({ offset: true });

/**
 * Why a delivery is released. `manual`: someone released the hold with a reason (a release row). `advance_paid`: the
 * advance invoice has nothing left open. `credit_terms`: the order was agreed on credit terms and the customer is inside
 * its credit limit now. An order with no advance line has no kind and is not held.
 */
export const DELIVERY_GATE_RELEASE_KINDS = ['manual', 'advance_paid', 'credit_terms'] as const;
export const DeliveryGateReleaseKindSchema = z.enum(DELIVERY_GATE_RELEASE_KINDS);
export type DeliveryGateReleaseKind = z.infer<typeof DeliveryGateReleaseKindSchema>;

export const DeliveryGateStatusSchema = z.strictObject({
  /** True exactly when DeliveryGate.assertReleasable would refuse now. */
  held: z.boolean(),
  kind: DeliveryGateReleaseKindSchema.nullable(),
  /** Why it is held, or the release reason typed for a `manual` release; null otherwise. */
  reason: z.string().nullable(),
  /** The user who released it (`manual` only). */
  releasedBy: z.guid().nullable(),
  releasedAt: isoDateTime.nullable(),
});
export type DeliveryGateStatus = z.infer<typeof DeliveryGateStatusSchema>;
