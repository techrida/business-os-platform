import { formatAddressLines, type DeliveryOrderView } from '@bos/contracts';
import { z } from 'zod';

import { warrantyEnd } from '../dispatch/hold-state';

export const DeliveryNoteRenderViewSchema = z.strictObject({
  number: z.string(),
  dispatchedOn: z.string(),
  seller: z.strictObject({ legalName: z.string(), panVatNo: z.string().nullable() }),
  customerName: z.string(),
  salesOrderNumber: z.string(),
  shipToLines: z.array(z.string()),
  contact: z.string().nullable(),
  carrierNote: z.string().nullable(),
  lines: z.array(
    z.strictObject({
      lineNo: z.number().int(),
      itemCode: z.string(),
      itemName: z.string(),
      description: z.string(),
      quantity: z.string(),
      unitCode: z.string(),
      batchNo: z.string().nullable(),
      serialNos: z.array(z.string()),
      warrantyUntil: z.string().nullable(),
    }),
  ),
});
export type DeliveryNoteRenderView = z.infer<typeof DeliveryNoteRenderViewSchema>;

/** The source is incomplete, so there is no delivery note to render. */
export class RenderSourceMissingError extends Error {
  readonly kind = 'source_missing';
  constructor() {
    super('The delivery order has no renderable rows');
    this.name = 'RenderSourceMissingError';
  }
}

export function deliveryNotePdfFilename(number: string): string {
  return `${number.replaceAll('/', '-')}.pdf`;
}

/** Build a strict print allow-list. A delivery note never receives prices or costs. */
export function toDeliveryNoteRenderView(
  view: DeliveryOrderView,
  seller: { legalName: string; panVatNo: string | null },
): DeliveryNoteRenderView {
  if (view.number === null || view.dispatchedOn === null) throw new RenderSourceMissingError();
  const contactParts = [view.contactName, view.contactPhone].filter(
    (part): part is string => part !== null,
  );
  return DeliveryNoteRenderViewSchema.parse({
    number: view.number,
    dispatchedOn: view.dispatchedOn,
    seller,
    customerName: view.customerName,
    salesOrderNumber: view.salesOrderNumber,
    shipToLines: formatAddressLines(view.shipTo, view.shipTo.country),
    contact: contactParts.length === 0 ? null : contactParts.join(' · '),
    carrierNote: view.carrierNote,
    lines: view.lines.map((line) => ({
      lineNo: line.lineNo,
      itemCode: line.itemCode,
      itemName: line.itemName,
      description: line.description,
      quantity: line.quantity.includes('.') ? line.quantity.replace(/\.?0+$/, '') : line.quantity,
      unitCode: line.unitCode,
      batchNo: line.batchNo,
      serialNos: line.serials.map((serial) => serial.serialNo),
      warrantyUntil: warrantyEnd(view.dispatchedOn!, line.warrantyMonths),
    })),
  });
}
