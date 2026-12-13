import { formatCustomerDate, formatMoney } from '@bos/locale';
import { documentCsp } from '../../invoices/render/frozen-logo';
import { esc } from '../../quotations/render/layouts/shared';
import type { StatementData, StatementLineKind } from './statement-build';
const LABELS: Record<StatementLineKind, string> = {
  invoice: 'Invoice',
  debit_note: 'Debit note',
  credit_note: 'Credit note',
  payment: 'Payment',
  payment_reversed: 'Payment reversed',
};
const CSS = `
@page { size: A4; margin: 14mm 13mm 16mm; }
:root { color-scheme: light; --brand: #2563eb; --ink: #0f172a; --muted: #475569; --line: #e2e8f0; }
* { box-sizing: border-box; }
body { font: 9pt/1.5 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: var(--ink); margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; overflow-wrap: anywhere; }
h1, h2, p { margin: 0; }
h1 { color: var(--brand); font-size: 22pt; text-transform: uppercase; letter-spacing: .045em; }
h2 { font-size: 11pt; margin-top: 20pt; }
.head { margin-bottom: 20pt; }
.legal { font-weight: 700; font-size: 11pt; }
.muted { color: var(--muted); }
.meta { width: 100%; border-collapse: collapse; }
.meta th, .meta td { padding: 1.5pt 0; vertical-align: top; text-align: left; }
.meta th { padding-right: 8pt; color: var(--muted); font-weight: 400; }
.items { width: 100%; border-collapse: collapse; margin-top: 10pt; }
.items thead { display: table-header-group; }
.items th { padding: 6pt 5pt; background: var(--brand); color: #fff; text-align: left; font-size: 7.5pt; text-transform: uppercase; }
.items td { padding: 6pt 5pt; vertical-align: top; }
.items tbody tr:nth-child(even) { background: #f1f5f9; }
tr { break-inside: avoid; }
.items .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.foot { margin-top: 26pt; padding: 8pt 0; border-top: .5pt solid var(--line); border-bottom: 5pt solid var(--brand); font-size: 8pt; color: var(--muted); break-inside: avoid; }
`;
/** Self-contained working document: every value escaped, and no network resources. */
export function renderStatementHtml(data: StatementData): string {
  const sections = data.sections
    .map((section) => {
      const money = (value: string | null) =>
        value === null ? '' : esc(formatMoney(value, section.currency));
      const rows = section.lines
        .map(
          (line) =>
            `<tr><td>${esc(formatCustomerDate(line.date))}</td><td>${esc(LABELS[line.kind])}</td><td>${esc(line.number)}</td><td>${line.dueDate ? esc(formatCustomerDate(line.dueDate)) : ''}</td><td class="num">${money(line.debit)}</td><td class="num">${money(line.credit)}</td><td class="num">${money(line.balance)}</td></tr>`,
        )
        .join('');
      return `<h2>${esc(section.currency)}</h2><table class="items"><thead><tr><th>Date</th><th>Document</th><th>Number</th><th>Due date</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody><tr><td></td><td>Opening balance</td><td></td><td></td><td></td><td></td><td class="num">${money(section.opening)}</td></tr>${rows}</tbody><tfoot><tr><td></td><td>Closing balance</td><td></td><td></td><td class="num">${money(section.totalDebit)}</td><td class="num">${money(section.totalCredit)}</td><td class="num">${money(section.closing)}</td></tr></tfoot></table>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${documentCsp(null)}"><style>${CSS}</style></head><body><div class="head"><h1>Statement of account</h1><p class="legal">${esc(data.companyName)}</p></div><table class="meta"><tbody><tr><th>Customer</th><td>${esc(data.customerName)}</td></tr><tr><th>Period</th><td>${esc(formatCustomerDate(data.from))} to ${esc(formatCustomerDate(data.to))}</td></tr><tr><th>Generated on</th><td>${esc(formatCustomerDate(data.generatedOn))}</td></tr></tbody></table>${sections || '<p class="muted">No transactions in this period.</p>'}<div class="foot">A positive balance is the amount owed to ${esc(data.companyName)}; a negative balance is a credit in the customer's favour.</div></body></html>`;
}
