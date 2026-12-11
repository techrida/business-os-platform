// The statement of account as one self-contained HTML page for Gotenberg (Chromium) to print as an A4 PDF (P7 C26).
// Same rules as the invoice page: inline CSS only, no external URL, script, image or font file, and a CSP that forbids
// anything else, so a render never reaches the network. Money goes through `@bos/locale` `formatMoney`.
import { formatCustomerDate, formatMoney } from '@bos/locale';

import { documentCsp } from '../../invoices/render/frozen-logo';
import { esc } from '../../quotations/render/layouts/shared';
import type { StatementData, StatementLineKind, StatementSection } from './statement-build';

const CSS = `
  @page { size: A4; margin: 14mm 13mm 16mm; }
  * { box-sizing: border-box; }
  body {
    font: 9pt/1.5 'Noto Sans', 'Noto Sans Devanagari', sans-serif;
    color: #0f172a;
    margin: 0;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
    overflow-wrap: anywhere;
  }
  h1, h2, p { margin: 0; }
  h1 { color: #2563eb; font-size: 22pt; text-transform: uppercase; letter-spacing: 0.045em; }
  h2 { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 18pt; }
  .legal { font-weight: 700; font-size: 11pt; }
  .muted { color: #475569; }
  .meta { width: 100%; border-collapse: collapse; margin-top: 12pt; }
  .meta th, .meta td { padding: 1.5pt 0; vertical-align: top; }
  .meta th { padding-right: 8pt; color: #475569; text-align: left; font-weight: 400; white-space: nowrap; }
  .items { width: 100%; border-collapse: collapse; margin-top: 20pt; }
  .items thead { display: table-header-group; }
  .items th { padding: 6pt 5pt; background: #2563eb; color: #fff; text-align: left; font-size: 7.5pt; text-transform: uppercase; }
  .items td { padding: 6pt 5pt; vertical-align: top; }
  .items tbody tr:nth-child(even) { background: #f1f5f9; }
  tr { break-inside: avoid; }
  .items .num, .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .items tfoot td { padding: 8pt 5pt; border-top: .5pt solid #e2e8f0; font-weight: 700; }
  .foot {
    margin-top: 26pt;
    padding: 8pt 0;
    border-top: .5pt solid #e2e8f0;
    border-bottom: 5pt solid #2563eb;
    font-size: 8pt;
    color: #475569;
    break-inside: avoid;
  }
`;

const KIND_LABEL: Record<StatementLineKind, string> = {
  invoice: 'Invoice',
  debit_note: 'Debit note',
  credit_note: 'Credit note',
  payment: 'Payment',
  payment_reversed: 'Payment reversed',
};

/** One self-contained HTML page for Gotenberg to print as a PDF. */
export function renderStatementHtml(data: StatementData): string {
  const meta = [
    ['Customer', data.customerName],
    ['Period', `${formatCustomerDate(data.from)} to ${formatCustomerDate(data.to)}`],
    ['Generated on', formatCustomerDate(data.generatedOn)],
  ]
    .map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`)
    .join('');

  const sections =
    data.sections.length === 0
      ? '<p class="muted">No transactions in this period.</p>'
      : data.sections.map((section) => sectionTable(section)).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${documentCsp(null)}">
<title>Statement of account</title>
<style>${CSS}</style>
</head>
<body>
<header class="head">
  <div>
    <h1>Statement of account</h1>
    <p class="legal">${esc(data.companyName)}</p>
  </div>
</header>
<table class="meta">${meta}</table>
${sections}
<div class="foot">A positive balance is the amount owed to ${esc(data.companyName)}; a negative balance is a credit in the customer's favour.</div>
</body>
</html>`;
}

function sectionTable(section: StatementSection): string {
  const currency = section.currency;
  const lines = section.lines
    .map(
      (line) => `<tr>
  <td>${esc(formatCustomerDate(line.date))}</td>
  <td>${esc(KIND_LABEL[line.kind])}</td>
  <td>${esc(line.number)}</td>
  <td>${line.dueDate === null ? '' : esc(formatCustomerDate(line.dueDate))}</td>
  <td class="num">${line.debit === null ? '' : esc(formatMoney(line.debit, currency))}</td>
  <td class="num">${line.credit === null ? '' : esc(formatMoney(line.credit, currency))}</td>
  <td class="num">${esc(formatMoney(line.balance, currency))}</td>
</tr>`,
    )
    .join('\n');
  return `<h2>${currency}</h2>
<table class="items">
<thead>
<tr><th>Date</th><th>Document</th><th>Number</th><th>Due date</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr>
</thead>
<tbody>
<tr><td></td><td>Opening balance</td><td></td><td></td><td class="num"></td><td class="num"></td><td class="num">${esc(formatMoney(section.opening, currency))}</td></tr>
${lines}
</tbody>
<tfoot>
<tr><td></td><td>Closing balance</td><td></td><td></td><td class="num">${esc(formatMoney(section.totalDebit, currency))}</td><td class="num">${esc(formatMoney(section.totalCredit, currency))}</td><td class="num">${esc(formatMoney(section.closing, currency))}</td></tr>
</tfoot>
</table>`;
}
