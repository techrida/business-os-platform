// The vendor portal's RFQ view mappers (P4 unit PV3). Serves the NFR "a vendor sees only what we meant to show": each
// view is built field by field from named inputs and parsed by its strict contract schema, so a row with extra
// columns (estimates, budget code, recommendation, who created it) cannot ride along, and a schema that gains a key
// is caught by portal-vendor-rfq.contract.test.ts.
import {
  VendorPortalRfqListItemSchema,
  VendorPortalRfqViewSchema,
  type VendorPortalRfqListItem,
  type VendorPortalRfqView,
} from '@bos/contracts';

/** What the view reads of an RFQ row. */
export interface RfqSource {
  id: string;
  number: string;
  deadline: Date;
}

/** What the view reads of a line of the RFQ's purchase request (never its estimated price or specification). */
export interface RfqLineSource {
  lineNo: number;
  description: string;
  uom: string;
  quantity: string;
}

/** A shared file of the RFQ whose newest version is clean, as the store reads it. */
export interface RfqFileSource {
  documentId: string;
  ownerType: string;
  ownerId: string;
  filename: string;
  sizeBytes: number;
}

/** The list row of one RFQ. */
export function toRfqListItem(src: RfqSource): VendorPortalRfqListItem {
  return VendorPortalRfqListItemSchema.parse({
    id: src.id,
    number: src.number,
    deadline: src.deadline.toISOString(),
  });
}

/** The full view of one RFQ: its header, the lines to quote in line order, and the shared files by name. */
export function toRfqView(
  src: RfqSource,
  lines: readonly RfqLineSource[],
  files: readonly RfqFileSource[],
): VendorPortalRfqView {
  return VendorPortalRfqViewSchema.parse({
    id: src.id,
    number: src.number,
    deadline: src.deadline.toISOString(),
    lines: [...lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        lineNo: l.lineNo,
        description: l.description,
        uom: l.uom,
        quantity: l.quantity,
      })),
    files: [...files]
      .sort(
        (a, b) => a.filename.localeCompare(b.filename) || a.documentId.localeCompare(b.documentId),
      )
      .map((f) => ({ documentId: f.documentId, filename: f.filename, sizeBytes: f.sizeBytes })),
  });
}
