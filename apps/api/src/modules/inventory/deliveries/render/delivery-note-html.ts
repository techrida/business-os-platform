import {
  bsLongOfDay,
  formatCustomerDate,
  type CustomerDateFormat,
  type NumberSystems,
} from '@bos/locale';

import { documentCsp, printableLogo } from '../../../invoices/render/frozen-logo';
import type { DeliveryNoteRenderView } from './delivery-note-view';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function dateCell(isoDate: string, dateFormat: CustomerDateFormat): string {
  const gregorian = escapeHtml(formatCustomerDate(isoDate, dateFormat));
  const bs = bsLongOfDay(isoDate);
  return bs === null ? gregorian : `${gregorian} <span class="bs">(${escapeHtml(bs)})</span>`;
}

const CSS = `
  @page { size: A4; margin: 16mm 14mm 18mm; }
  * { box-sizing: border-box; }
  html { font-size: 10pt; }
  body { font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #1a1a1a; line-height: 1.4; margin: 0; }
  h1 { font-size: 20pt; margin: 0; }
  h2 { font-size: 10pt; margin: 14pt 0 4pt; text-transform: uppercase; letter-spacing: 0.06em; color: #444; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16pt; }
  .logo { display: block; max-height: 56px; max-width: 60mm; margin-bottom: 6pt; }
  .muted { color: #555; }
  .addr { white-space: pre-wrap; }
  .parties { display: flex; gap: 24pt; margin-top: 14pt; }
  .parties > div { flex: 1; }
  .meta { margin-top: 12pt; }
  .bs { color: #555; font-size: 9pt; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 14pt; }
  table.items thead { display: table-header-group; }
  table.items th { text-align: left; background: #f1f1f1; border-bottom: 1pt solid #888; padding: 4pt 5pt; font-size: 9pt; }
  table.items td { padding: 4pt 5pt; border-bottom: 0.5pt solid #ccc; vertical-align: top; }
  tr { page-break-inside: avoid; }
  .receipt { margin-top: 36pt; display: grid; grid-template-columns: 2fr 2fr 1fr; gap: 18pt; }
  .receipt-field { border-top: 1pt solid #333; padding-top: 4pt; }
  .foot { margin-top: 18pt; font-size: 8.5pt; color: #666; }
`;

export interface RenderDeliveryNoteOptions {
  numberSystems: NumberSystems;
  dateFormat: CustomerDateFormat;
  logoDataUrl: string | null;
}

/** A self-contained, escaped delivery note for Chromium. It intentionally prints no commercial amounts. */
export function renderDeliveryNoteHtml(
  view: DeliveryNoteRenderView,
  options: RenderDeliveryNoteOptions,
): string {
  const logo = printableLogo(options.logoDataUrl);
  const logoImg = logo
    ? `<img class="logo" src="${escapeHtml(logo)}" alt="${escapeHtml(view.seller.legalName)}">`
    : '';
  const lines = view.lines
    .map(
      (line) => `<tr>
        <td>${line.lineNo}</td>
        <td><strong>${escapeHtml(line.itemCode)} · ${escapeHtml(line.itemName)}</strong><br>${escapeHtml(line.description)}</td>
        <td>${escapeHtml(line.quantity)} ${escapeHtml(line.unitCode)}</td>
        <td>${line.batchNo === null ? '' : escapeHtml(line.batchNo)}</td>
        <td>${escapeHtml(line.serialNos.join(', '))}</td>
        <td>${line.warrantyUntil === null ? '' : dateCell(line.warrantyUntil, options.dateFormat)}</td>
      </tr>`,
    )
    .join('');
  const shipTo = view.shipToLines
    .map((line) => `<div class="addr">${escapeHtml(line)}</div>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${documentCsp(logo)}">
<title>Delivery note ${escapeHtml(view.number)}</title>
<style>${CSS}</style>
</head>
<body>
  <div class="head">
    <div>${logoImg}<strong>${escapeHtml(view.seller.legalName)}</strong>${view.seller.panVatNo ? `<div class="muted">PAN ${escapeHtml(view.seller.panVatNo)}</div>` : ''}</div>
    <div><h1>Delivery note</h1><div>${escapeHtml(view.number)}</div><div>Date: ${dateCell(view.dispatchedOn, options.dateFormat)}</div></div>
  </div>
  <div class="parties">
    <div><h2>Deliver to</h2><strong>${escapeHtml(view.customerName)}</strong>${shipTo}${view.contact ? `<div>${escapeHtml(view.contact)}</div>` : ''}</div>
    <div><h2>Sales order</h2>${escapeHtml(view.salesOrderNumber)}</div>
  </div>
  <table class="items">
    <thead><tr><th>#</th><th>Item</th><th>Quantity</th><th>Batch</th><th>Serial numbers</th><th>Warranty until</th></tr></thead>
    <tbody>${lines}</tbody>
  </table>
  ${view.carrierNote ? `<p><strong>Carrier:</strong> ${escapeHtml(view.carrierNote)}</p>` : ''}
  <div class="receipt">
    <div class="receipt-field">Received by</div><div class="receipt-field">Signature</div><div class="receipt-field">Date</div>
  </div>
  <div class="foot">Delivery note ${escapeHtml(view.number)} · ${escapeHtml(view.customerName)}</div>
</body>
</html>`;
}
