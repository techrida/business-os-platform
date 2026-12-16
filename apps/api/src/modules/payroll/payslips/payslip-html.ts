// Renders one payslip as a self-contained HTML page for Gotenberg (P7 unit F31). Inline CSS only, no external URL,
// script, image or font file; every text is escaped. The full page is one employee's result in one run.
import { DEFAULT_NUMBER_SYSTEMS, formatMoney } from '@bos/locale';

import { documentCsp } from '../../invoices/render/frozen-logo';

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface PayslipViewLine {
  code: string;
  name: string;
  amount: string;
}
export interface PayslipView {
  companyLegalName: string;
  employeeName: string;
  employeeNo: string;
  periodName: string;
  periodStart: string;
  periodEnd: string;
  earnings: PayslipViewLine[];
  deductions: PayslipViewLine[];
  employerContributions: PayslipViewLine[];
  gross: string;
  totalDeductions: string;
  net: string;
}

const CSS = `
  @page { size: A4; margin: 16mm 14mm 18mm; }
  * { box-sizing: border-box; }
  html { font-size: 10pt; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    color: #1a1a1a;
    line-height: 1.4;
    margin: 0;
  }
  h1 { font-size: 20pt; margin: 0; letter-spacing: 0.02em; }
  h2 { font-size: 10pt; margin: 14pt 0 4pt; text-transform: uppercase; letter-spacing: 0.06em; color: #444; }
  .company { font-weight: 600; font-size: 11pt; margin-top: 2pt; }
  table { width: 100%; border-collapse: collapse; margin-top: 8pt; }
  th { text-align: left; background: #f1f1f1; border-bottom: 1pt solid #888; padding: 4pt 5pt; font-size: 9pt; }
  td { padding: 4pt 5pt; border-bottom: 0.5pt solid #ccc; vertical-align: top; }
  tr { page-break-inside: avoid; }
  .meta td:first-child { width: 30%; color: #555; }
  .meta td { border-bottom: none; padding: 2pt 0; }
  .num { text-align: right; white-space: nowrap; }
  .totals { margin-top: 12pt; width: 65%; margin-left: auto; }
  .totals td { padding: 3pt 5pt; }
  .totals tr.net td { border-top: 1pt solid #333; font-weight: 700; font-size: 11pt; }
  .foot { margin-top: 18pt; font-size: 8.5pt; color: #666; }
`;

function section(title: string, lines: PayslipViewLine[], fmt: (amount: string) => string): string {
  if (lines.length === 0) return '';
  const rows = lines
    .map(
      (line) => `
      <tr>
        <td>${escapeHtml(line.code)} ${escapeHtml(line.name)}</td>
        <td class="num">${fmt(line.amount)}</td>
      </tr>`,
    )
    .join('');
  return `
    <h2>${title}</h2>
    <table class="lines">
      <thead>
        <tr><th>Component</th><th class="num">Amount</th></tr>
      </thead>
      <tbody>${rows}
      </tbody>
    </table>`;
}

/** The full HTML page for Gotenberg. Every text is escaped; no URL, script, image or font file. */
export function renderPayslipHtml(view: PayslipView): string {
  const fmt = (amount: string): string =>
    escapeHtml(formatMoney(amount, 'NPR', { numberSystems: DEFAULT_NUMBER_SYSTEMS }));
  const text = escapeHtml;
  const hasEmployer = view.employerContributions.length > 0;
  const meta: [string, string][] = [
    ['Employee', text(view.employeeName)],
    ['Employee no.', text(view.employeeNo)],
    ['Month', text(view.periodName)],
    ['Period', `${text(view.periodStart)} to ${text(view.periodEnd)}`],
  ];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${documentCsp(null)}">
<title>Payslip ${text(view.periodName)}</title>
<style>${CSS}</style>
</head>
<body>
  <h1>Payslip</h1>
  <div class="company">${text(view.companyLegalName)}</div>
  <table class="meta">
    <tbody>
${meta.map(([label, value]) => `      <tr><td>${label}</td><td>${value}</td></tr>`).join('\n')}
    </tbody>
  </table>
${section('Earnings', view.earnings, fmt)}
${section('Deductions', view.deductions, fmt)}
${section('Employer contributions', view.employerContributions, fmt)}
  <table class="totals">
    <tbody>
      <tr><td>Gross pay</td><td class="num">${fmt(view.gross)}</td></tr>
      <tr><td>Total deductions</td><td class="num">${fmt(view.totalDeductions)}</td></tr>
      <tr class="net"><td>Net pay</td><td class="num">${fmt(view.net)}</td></tr>
    </tbody>
  </table>${
    hasEmployer
      ? `
  <p class="foot">Employer contributions are paid by the company and are not taken from your pay.</p>`
      : ''
  }
</body>
</html>
`;
}

/** `payslip-<period name in lower case, every run of other characters as one '-'>.pdf`; `payslip.pdf` when that is empty. */
export function payslipPdfFilename(periodName: string): string {
  const slug = periodName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'payslip.pdf' : `payslip-${slug}.pdf`;
}
