// Pure rules of goods and service receipts (P4 unit P4r): what a draft may take in, serial counts, the PO status that
// follows from what was received, the lines of a reversal and the progress rows. No I/O, so every rule is cheap to
// table-test. Serves the NFRs "amounts are exact" (decimal.js on numeric(18,4) strings, never JS numbers) and
// "no gaps in a numbered series" (the GRN number is the service's, taken last).
import {
  ConfirmReceiptBodySchema,
  type ConfirmReceiptBody,
  type PoStatus,
  type ReceiptKind,
} from '@bos/contracts';
import type { receiptLineBatches, receiptLines, receipts, receiptSerials } from '@bos/db';
import { Dec, roundMoney } from '@bos/money-rules';
import Decimal from 'decimal.js';
import { z } from 'zod';

/** The numbering series key. Its prefix is `GRN`, as in GRN-2082/83-00001. */
export const RECEIPT_SERIES = 'GRN';

/** The audit entity type of the module's domain events. */
export const RECEIPT_AUDIT_ENTITY = 'receipts';

/** A PO takes new receipts only in these statuses. */
export const RECEIVING_PO_STATUSES: readonly PoStatus[] = ['issued', 'partially_received'];

/**
 * The PO statuses that follow the quantities received. Within these the service derives the status instead of
 * walking PO_TRANSITIONS (a reversal moves fully_received -> partially_received -> issued, which the table now
 * allows, but the status is what the quantities say, not a step). Any other status (amendment_pending, closed,
 * short_closed, cancelled) is not touched.
 */
export const RECEIPT_DERIVED_PO_STATUSES: readonly PoStatus[] = [
  'issued',
  'partially_received',
  'fully_received',
];

/** Machine-readable causes of a 422 from this module (the HTTP filter's whitelist is the lead's wiring). */
export const RECEIPT_ERROR_CODES = [
  'over_receipt',
  'po_line_unknown',
  'duplicate_po_line',
  'receipt_kind_mismatch',
  'serials_required',
  'serials_not_allowed',
  'serial_duplicate',
] as const;
export type ReceiptErrorCode = (typeof RECEIPT_ERROR_CODES)[number];

export interface ReceiptViolation {
  code: ReceiptErrorCode;
  message: string;
}
const violation = (code: ReceiptErrorCode, message: string): ReceiptViolation => ({
  code,
  message,
});

// ------------------------------------------------------------------------------------------------- body

/**
 * The create body is the contract's confirm body: one PO, kind, date, and lines with serials. Strict, and no line
 * names an over-receipt exception (F1-Q39: more than is open needs a PO amendment first).
 */
export const CreateReceiptBodySchema = ConfirmReceiptBodySchema;
export type CreateReceiptBody = ConfirmReceiptBody;

export const ListReceiptsQuerySchema = z.strictObject({ purchaseOrderId: z.guid() });
export type ListReceiptsQuery = z.infer<typeof ListReceiptsQuerySchema>;

// ------------------------------------------------------------------------------------------------- facts

/** The fields of a PO line the rules read. Quantities are numeric(18,4) strings. */
export interface PoLineFacts {
  id: string;
  lineNo: number;
  kind: ReceiptKind;
  description: string;
  uom: string;
  orderedQuantity: string;
  cancelledQuantity: string;
  requiresSerials: boolean;
  itemId: string | null;
}

/** The catalogue facts of a PO line's item, read in the transaction (catalog_items has the tenant row rule). */
export interface ReceiptItemFacts {
  code: string;
  itemType: 'stock' | 'non_stock' | 'service';
  tracking: 'none' | 'serial' | 'batch';
  categoryId: string | null;
}
export type ReceiptLineBatchRow = typeof receiptLineBatches.$inferSelect;
/** Codes and links a receipt read adds to its rows; NO_STOCK_VIEW when there is nothing to add. */
export interface ReceiptStockView {
  itemIdByPoLine: ReadonlyMap<string, string>;
  warehouseCodes: ReadonlyMap<string, string>;
  locationCodes: ReadonlyMap<string, string>;
  noticeByReceipt: ReadonlyMap<string, string>;
  batches: readonly ReceiptLineBatchRow[];
}
export const NO_STOCK_VIEW: ReceiptStockView = {
  itemIdByPoLine: new Map(),
  warehouseCodes: new Map(),
  locationCodes: new Map(),
  noticeByReceipt: new Map(),
  batches: [],
};

/** Quantities on one PO line: non-discarded lines (`net`, what the DB guard sums), confirmed ones and drafts. */
export interface LineQuantities {
  net: string;
  confirmed: string;
  draft: string;
}

const qty = (value: string | number | Decimal) => new Decimal(value).toFixed(4);

/**
 * F1-Q39 (Kuu, 2026-11-20): a receipt never takes more than is still open on a PO line. The sentence tells the
 * receiver what to do: Procurement amends the order first.
 */
export function overReceiptMessage(lineNo: number, open: string | Decimal): string {
  return `Line ${lineNo} has only ${new Decimal(open).toFixed()} still open on the purchase order. To receive more, ask Procurement to amend the purchase order first.`;
}

/** What a PO line has room for: ordered - cancelled - net received (drafts reserve their quantity). */
export function openQuantity(line: PoLineFacts, net: string | undefined): Decimal {
  return new Decimal(line.orderedQuantity).minus(line.cancelledQuantity).minus(net ?? 0);
}

// ------------------------------------------------------------------------------------------------- serials

/**
 * The serials rule of one line: a line that requires serials takes a whole number of units and exactly as many
 * serials; a line that does not, takes none. `quantity` is the line's quantity, `serialNos` the serials on it.
 */
export function serialViolation(
  requiresSerials: boolean,
  quantity: string,
  serialCount: number,
  serialNos: readonly string[] = [],
): ReceiptViolation | null {
  const q = new Decimal(quantity);
  if (!requiresSerials) {
    return serialCount > 0
      ? violation('serials_not_allowed', 'This line does not take serial numbers')
      : null;
  }
  if (!q.isInteger() || serialCount !== q.toNumber()) {
    return violation(
      'serials_required',
      `This line needs one serial number for each of its ${q.toFixed()} unit(s) (whole units), got ${serialCount}`,
    );
  }
  if (new Set(serialNos).size !== serialNos.length) {
    return violation('serial_duplicate', 'A serial number appears twice on this line');
  }
  return null;
}

/**
 * TR-Q12b (Kuu, 2026-11-20): a serial number names one physical item, so it may appear only once in a whole
 * receipt, across its lines as well as within one. Returns the first repeated serial number, or null.
 */
export function repeatedSerialAcrossLines(
  lines: readonly { serialNos: readonly string[] }[],
): string | null {
  const seen = new Set<string>();
  for (const line of lines) {
    for (const serialNo of new Set(line.serialNos)) {
      if (seen.has(serialNo)) return serialNo;
      seen.add(serialNo);
    }
  }
  return null;
}

/** The answer when one serial number is on two lines of the same receipt. */
export const serialOnTwoLines = (serialNo: string): ReceiptViolation =>
  violation(
    'serial_duplicate',
    `Serial number ${serialNo} is on two lines of this receipt. Each item has its own serial number, so enter it once.`,
  );

// ------------------------------------------------------------------------------------------------- draft

/**
 * The first rule a draft's lines break, or null. `poLines` are the PO's own lines (so a line of another PO is
 * unknown), `netByLine` the net quantity every receipt line already took, by PO line id (a missing id is zero).
 * Run after the PO and its lines are locked, so nobody else changes what is open meanwhile.
 */
export function validateDraftLines(
  kind: ReceiptKind,
  lines: CreateReceiptBody['lines'],
  poLines: ReadonlyMap<string, PoLineFacts>,
  netByLine: ReadonlyMap<string, string>,
): ReceiptViolation | null {
  const seen = new Set<string>();
  for (const l of lines) {
    const po = poLines.get(l.poLineId);
    if (po === undefined) {
      return violation(
        'po_line_unknown',
        `PO line ${l.poLineId} is not a line of this purchase order`,
      );
    }
    if (seen.has(l.poLineId)) {
      return violation('duplicate_po_line', `PO line ${po.lineNo} appears twice in this receipt`);
    }
    seen.add(l.poLineId);
    if (po.kind !== kind) {
      return violation(
        'receipt_kind_mismatch',
        `PO line ${po.lineNo} is a ${po.kind} line; a ${kind} receipt cannot take it`,
      );
    }
    const open = openQuantity(po, netByLine.get(po.id));
    if (new Decimal(l.quantity).greaterThan(open)) {
      return violation('over_receipt', overReceiptMessage(po.lineNo, Decimal.max(open, 0)));
    }
    const serials = l.serials ?? [];
    const bad = serialViolation(
      po.requiresSerials,
      l.quantity,
      serials.length,
      serials.map((s) => s.serialNo),
    );
    if (bad !== null) return { ...bad, message: `PO line ${po.lineNo}: ${bad.message}` };
  }
  const repeated = repeatedSerialAcrossLines(
    lines.map((l) => ({ serialNos: (l.serials ?? []).map((s) => s.serialNo) })),
  );
  return repeated === null ? null : serialOnTwoLines(repeated);
}

// ------------------------------------------------------------------------------------------------- PO status

export interface ReceivedRow {
  orderedQuantity: string;
  cancelledQuantity: string;
  /** Net of confirmed and reversed receipts (a reversed receipt nets to zero against its reversal). */
  receivedQuantity: string;
}

/**
 * The PO status the received quantities give: issued while nothing is, partially_received once anything is,
 * fully_received when every line has received at least what is left after cancellations.
 */
export function derivePoStatus(rows: readonly ReceivedRow[]): PoStatus {
  const anything = rows.some((r) => new Decimal(r.receivedQuantity).greaterThan(0));
  if (!anything) return 'issued';
  const covered = rows.every((r) =>
    new Decimal(r.receivedQuantity).greaterThanOrEqualTo(
      new Decimal(r.orderedQuantity).minus(r.cancelledQuantity),
    ),
  );
  return covered ? 'fully_received' : 'partially_received';
}

// ------------------------------------------------------------------------------------------------- reversal

/** The lines of a reversal: each original line negated in full, naming the line it reverses (AD16). */
export function reversalLinesOf(
  originals: readonly { id: string; lineNo: number; poLineId: string; quantity: string }[],
): { lineNo: number; poLineId: string; quantity: string; reversesReceiptLineId: string }[] {
  return originals.map((o) => ({
    lineNo: o.lineNo,
    poLineId: o.poLineId,
    quantity: qty(new Decimal(o.quantity).negated()),
    reversesReceiptLineId: o.id,
  }));
}

// ------------------------------------------------------------------------------------------------- progress

export interface PoProgressLine {
  poLineId: string;
  lineNo: number;
  kind: ReceiptKind;
  description: string;
  uom: string;
  requiresSerials: boolean;
  /** S26: the catalogue item of the PO line, or null for a free-text line. */
  itemId: string | null;
  itemCode: string | null;
  /** S26: null unless the item is a stock item. */
  itemTracking: 'none' | 'serial' | 'batch' | null;
  /** S26: true when the line's item is a stock item: the receipt asks for a location (and batches or serials). */
  stockItem: boolean;
  orderedQuantity: string;
  cancelledQuantity: string;
  /** Confirmed receipts net of reversals. */
  receivedQuantity: string;
  /** Taken by drafts that are not confirmed yet. */
  pendingQuantity: string;
  /** ordered - cancelled - received. Never below zero: an over-receipt is refused (F1-Q39). */
  openQuantity: string;
  /** Always 0.0000 until vendor bills exist (P4 unit A1). */
  billedQuantity: string;
}

export interface PoProgress {
  purchaseOrderId: string;
  vendorId: string;
  vendorName: string;
  number: string;
  status: PoStatus;
  lines: PoProgressLine[];
  /**
   * Which kinds of receipt the caller may make and confirm on this order, from their live grants (mayReceiveKind):
   * the warehouse both, the request's requester a service, anyone else neither (they only read).
   */
  can?: { goods: boolean; service: boolean };
}

export function progressRowsOf(
  poLines: readonly PoLineFacts[],
  quantities: ReadonlyMap<string, LineQuantities>,
  items: ReadonlyMap<string, ReceiptItemFacts> = new Map(),
): PoProgressLine[] {
  return [...poLines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => {
      const q = quantities.get(l.id);
      const item = l.itemId === null ? undefined : items.get(l.itemId);
      const stockItem = item?.itemType === 'stock';
      const received = new Decimal(q?.confirmed ?? 0);
      return {
        poLineId: l.id,
        lineNo: l.lineNo,
        kind: l.kind,
        description: l.description,
        uom: l.uom,
        requiresSerials: l.requiresSerials,
        itemId: l.itemId,
        itemCode: item?.code ?? null,
        itemTracking: stockItem ? item.tracking : null,
        stockItem,
        orderedQuantity: qty(l.orderedQuantity),
        cancelledQuantity: qty(l.cancelledQuantity),
        receivedQuantity: qty(received),
        pendingQuantity: qty(q?.draft ?? 0),
        openQuantity: qty(
          new Decimal(l.orderedQuantity).minus(l.cancelledQuantity).minus(received),
        ),
        billedQuantity: qty(0),
      };
    });
}

// ------------------------------------------------------------------------------------------------- DTOs

export type ReceiptRow = typeof receipts.$inferSelect;
export type ReceiptLineRow = typeof receiptLines.$inferSelect;
export type ReceiptSerialRow = typeof receiptSerials.$inferSelect;

export interface ReceiptLineDto {
  id: string;
  lineNo: number;
  poLineId: string;
  quantity: string;
  itemId: string | null;
  locationId: string | null;
  locationCode: string | null;
  stockPosted: boolean;
  batches: { batchNo: string; quantity: string; expiryOn: string | null }[];
  reversesReceiptLineId: string | null;
  inspection: string | null;
  discrepancyNote: string | null;
  serials: { serialNo: string; batchNo: string | null; warrantyUntil: string | null }[];
}

/**
 * What the caller may do with one receipt, from their live grants (mayReceiveKind, the rule each command enforces)
 * and the statuses each command needs: confirm a draft while the order takes receipts, discard a draft, reverse a
 * confirmed receipt that is not itself a reversal while the order's status comes from its receipts. A read-only
 * reader (procurement on a service, the accountant, finance) gets none.
 */
export interface ReceiptCan {
  confirm: boolean;
  discard: boolean;
  reverse: boolean;
}

export function receiptCan(
  mayReceive: boolean,
  receipt: { status: ReceiptDto['status']; reversesReceiptId: string | null },
  poStatus: PoStatus,
): ReceiptCan {
  return {
    confirm: mayReceive && receipt.status === 'draft' && RECEIVING_PO_STATUSES.includes(poStatus),
    discard: mayReceive && receipt.status === 'draft',
    reverse:
      mayReceive &&
      receipt.status === 'confirmed' &&
      receipt.reversesReceiptId === null &&
      RECEIPT_DERIVED_PO_STATUSES.includes(poStatus),
  };
}

export interface ReceiptDto {
  id: string;
  number: string;
  purchaseOrderId: string;
  kind: ReceiptKind;
  receivedAt: string;
  location: string | null;
  warehouseId: string | null;
  warehouseCode: string | null;
  deliveryNoticeId: string | null;
  status: 'draft' | 'confirmed' | 'reversed' | 'discarded';
  createdBy: string;
  confirmedBy: string | null;
  confirmedAt: string | null;
  reversesReceiptId: string | null;
  reversalReason: string | null;
  version: number;
  createdAt: string;
  lines: ReceiptLineDto[];
  /** Set by the list and detail reads; the write routes leave it out. */
  can?: ReceiptCan;
}

export function toReceiptDto(
  row: ReceiptRow,
  lines: readonly ReceiptLineRow[],
  serials: readonly ReceiptSerialRow[],
  view: ReceiptStockView = NO_STOCK_VIEW,
): ReceiptDto {
  return {
    id: row.id,
    number: row.number,
    purchaseOrderId: row.purchaseOrderId,
    kind: row.kind,
    receivedAt: row.receivedAt,
    location: row.location,
    warehouseId: row.warehouseId,
    warehouseCode:
      row.warehouseId === null ? null : (view.warehouseCodes.get(row.warehouseId) ?? null),
    deliveryNoticeId: view.noticeByReceipt.get(row.id) ?? null,
    status: row.status,
    createdBy: row.createdBy,
    confirmedBy: row.confirmedBy,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    reversesReceiptId: row.reversesReceiptId,
    reversalReason: row.reversalReason,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    lines: [...lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        poLineId: l.poLineId,
        quantity: l.quantity,
        itemId: view.itemIdByPoLine.get(l.poLineId) ?? null,
        locationId: l.locationId,
        locationCode: l.locationId === null ? null : (view.locationCodes.get(l.locationId) ?? null),
        stockPosted: l.stockPosted,
        batches: view.batches
          .filter((batch) => batch.receiptLineId === l.id)
          .sort((a, b) => a.batchNo.localeCompare(b.batchNo))
          .map((batch) => ({
            batchNo: batch.batchNo,
            quantity: batch.quantity,
            expiryOn: batch.expiryOn,
          })),
        reversesReceiptLineId: l.reversesReceiptLineId,
        inspection: l.inspection,
        discrepancyNote: l.discrepancyNote,
        serials: serials
          .filter((s) => s.receiptLineId === l.id)
          .map((s) => ({
            serialNo: s.serialNo,
            batchNo: s.batchNo,
            warrantyUntil: s.warrantyUntil,
          })),
      })),
  };
}

/** The first stock-field problem of a draft's lines, or null. `items` holds the facts of each PO line's item. */
export function stockFieldViolation(
  lines: CreateReceiptBody['lines'],
  poLines: ReadonlyMap<string, PoLineFacts>,
  items: ReadonlyMap<string, ReceiptItemFacts>,
  warehouseId: string | undefined,
): {
  status: 400 | 422;
  code: 'bad_request' | 'batch_required' | 'serials_required';
  message: string;
} | null {
  const stockLine = (line: CreateReceiptBody['lines'][number]) => {
    const poLine = poLines.get(line.poLineId);
    const item =
      poLine?.itemId === null || poLine?.itemId === undefined
        ? undefined
        : items.get(poLine.itemId);
    return { poLine, item, isStock: item?.itemType === 'stock' };
  };
  const anyStockLine = lines.some((line) => stockLine(line).isStock);
  if (anyStockLine && warehouseId === undefined) {
    return {
      status: 400,
      code: 'bad_request',
      message: 'Choose the warehouse the stock goes into',
    };
  }
  if (!anyStockLine && warehouseId !== undefined) {
    return {
      status: 400,
      code: 'bad_request',
      message: 'This receipt has no stock line, so it takes no warehouse',
    };
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const { poLine, item, isStock } = stockLine(line);
    const lineNo = poLine?.lineNo ?? index + 1;
    if (!isStock && (line.locationId !== undefined || line.batches !== undefined)) {
      return {
        status: 400,
        code: 'bad_request',
        message: `PO line ${lineNo} is not a stock item, so it takes no location or batches`,
      };
    }
    if (!isStock) continue;
    if (line.locationId === undefined) {
      return {
        status: 400,
        code: 'bad_request',
        message: `PO line ${lineNo}: choose where this stock goes`,
      };
    }
    if (item?.tracking !== 'batch' && (line.batches?.length ?? 0) > 0) {
      return {
        status: 422,
        code: 'batch_required',
        message: `PO line ${lineNo} does not track batches`,
      };
    }
    if (item?.tracking === 'batch') {
      const batches = line.batches ?? [];
      if (batches.length === 0) {
        return {
          status: 422,
          code: 'batch_required',
          message: `PO line ${lineNo} needs one or more batches that add up to its quantity`,
        };
      }
      const batchNumbers = new Set<string>();
      for (const batch of batches) {
        const batchNo = batch.batchNo.trim();
        if (batchNumbers.has(batchNo)) {
          return {
            status: 422,
            code: 'batch_required',
            message: `PO line ${lineNo}: batch ${batchNo} is entered twice`,
          };
        }
        batchNumbers.add(batchNo);
      }
      const sum = batches.reduce((total, batch) => total.plus(batch.quantity), new Dec(0));
      if (!sum.equals(line.quantity)) {
        return {
          status: 422,
          code: 'batch_required',
          message: `PO line ${lineNo}: the batches add up to ${sum.toFixed()}, but ${new Dec(line.quantity).toFixed()} was received`,
        };
      }
    }
    if (
      item?.tracking === 'serial' &&
      commonWarranty(
        (line.serials ?? []).map((serial) => ({ warrantyUntil: serial.warrantyUntil ?? null })),
      ) === undefined
    ) {
      return {
        status: 422,
        code: 'serials_required',
        message: `PO line ${lineNo}: give every serial number on this line the same vendor warranty date`,
      };
    }
  }
  return null;
}

/** Line value in NPR: unit price x quantity x PO rate, half-up to 2 places; and the same in the PO currency. */
export function receiptLineValue(
  unitPrice: string,
  quantity: string,
  fxRate: string,
): { amount: string; valueNpr: string } {
  const amount = roundMoney(new Dec(unitPrice).times(quantity));
  const valueNpr = roundMoney(new Dec(unitPrice).times(quantity).times(fxRate));
  return { amount: amount.toFixed(2), valueNpr: valueNpr.toFixed(2) };
}

/** One vendor warranty date for the serials of a line: null when none is named, undefined when they differ. */
export function commonWarranty(
  serials: readonly { warrantyUntil?: string | null }[],
): string | null | undefined {
  const dates = serials
    .map((serial) => serial.warrantyUntil)
    .filter((date): date is string => date !== null && date !== undefined);
  if (dates.length === 0) return null;
  const [first] = dates;
  return dates.every((date) => date === first) ? first : undefined;
}
