// Purchase order acknowledgement (unit S07): the vendor's answer to the current PO version, the staff
// record of that answer with a proof file, and what staff and the vendor read back.
import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);

export const PO_ACKNOWLEDGEMENT_DECISIONS = ['acknowledged', 'cannot_fulfil'] as const;
export const PoAcknowledgementDecisionSchema = z.enum(PO_ACKNOWLEDGEMENT_DECISIONS);
export type PoAcknowledgementDecision = z.infer<typeof PoAcknowledgementDecisionSchema>;

/** Computed per version: no row is `awaiting`. */
export const PO_ACKNOWLEDGEMENT_STATES = ['awaiting', 'acknowledged', 'cannot_fulfil'] as const;
export const PoAcknowledgementStateSchema = z.enum(PO_ACKNOWLEDGEMENT_STATES);
export type PoAcknowledgementState = z.infer<typeof PoAcknowledgementStateSchema>;

/** Staff words for the three states (names/supply/ui.md section 5). */
export const PO_ACKNOWLEDGEMENT_STATE_LABELS: Readonly<Record<PoAcknowledgementState, string>> = {
  awaiting: 'Awaiting acknowledgement',
  acknowledged: 'Acknowledged',
  cannot_fulfil: 'Cannot fulfil',
};

const NOTE_REQUIRED = 'Say why the order cannot be fulfilled.';

const answerFields = {
  versionNo: z.number().int().min(1),
  decision: PoAcknowledgementDecisionSchema,
  promisedOn: z.iso.date().optional(),
  note: text(1000).optional(),
};

const noteForCannotFulfil = (b: {
  decision: PoAcknowledgementDecision;
  note?: string | undefined;
}) => b.decision !== 'cannot_fulfil' || (b.note !== undefined && b.note !== '');

/** The vendor's answer from the portal. */
export const AcknowledgePurchaseOrderBodySchema = z
  .strictObject(answerFields)
  .refine(noteForCannotFulfil, { message: NOTE_REQUIRED, path: ['note'] });
export type AcknowledgePurchaseOrderBody = z.infer<typeof AcknowledgePurchaseOrderBodySchema>;

/** Staff record the vendor's answer, with proof. */
export const RecordPoAcknowledgementBodySchema = z
  .strictObject({ ...answerFields, evidenceDocumentId: z.guid() })
  .refine(noteForCannotFulfil, { message: NOTE_REQUIRED, path: ['note'] });
export type RecordPoAcknowledgementBody = z.infer<typeof RecordPoAcknowledgementBodySchema>;

/** Staff view of the current version's answer. */
export const PoAcknowledgementViewSchema = z.strictObject({
  /** The PO's current version; 0 while the order is a draft (the panel then shows nothing). */
  versionNo: z.number().int().min(0),
  state: PoAcknowledgementStateSchema,
  promisedOn: z.iso.date().nullable(),
  note: z.string().nullable(),
  acknowledgedAt: z.iso.datetime().nullable(),
  acknowledgedByName: z.string().nullable(),
  recordedByStaffName: z.string().nullable(),
  evidenceDocumentId: z.guid().nullable(),
  /** When the reminder of this version was sent (the issuer's bell notice); null before. */
  reminderSentAt: z.iso.datetime().nullable(),
});
export type PoAcknowledgementView = z.infer<typeof PoAcknowledgementViewSchema>;

/** What the vendor reads back: no staff names, no document id, no note (section 15 of the S07 spec). */
export const VendorPortalPoAcknowledgementSchema = z.strictObject({
  versionNo: z.number().int().min(1),
  state: PoAcknowledgementStateSchema,
  promisedOn: z.iso.date().nullable(),
  acknowledgedAt: z.iso.datetime().nullable(),
});
export type VendorPortalPoAcknowledgement = z.infer<typeof VendorPortalPoAcknowledgementSchema>;
