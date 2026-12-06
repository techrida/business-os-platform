// The printable HTML of a contract version (C14): one self-contained A4 page set with the frozen clauses and the
// signature block, turned into a PDF by Gotenberg in the worker. Pure, so the render job and the template preview
// share it. Every value is escaped here: renderMerge does not escape.
import { esc } from '../../quotations/render/layouts/shared';

export interface ContractRenderView {
  number: string;
  title: string;
  versionNo: number;
  issuerLegalName: string;
  customerLegalName: string;
  clauses: readonly { title: string; body: string }[];
  signature: {
    companySignatoryLabel: string;
    customerAcceptanceLabel: string;
    showDate: boolean;
  };
  /** For a preview: a "Sample" mark on top. */
  sample: boolean;
}

const CSS = `@page { size: A4; margin: 20mm; }
body { font-family: 'Helvetica Neue', Arial, sans-serif; font-size: 10.5pt; color: #111827; line-height: 1.45; margin: 0; }
.mark { font-size: 9pt; font-weight: 700; letter-spacing: 0.2em; text-transform: uppercase; color: #b91c1c; margin-bottom: 6mm; }
.issuer { font-size: 9.5pt; color: #4b5563; }
h1 { font-size: 16pt; margin: 2mm 0 1mm; }
.ref { font-size: 9.5pt; color: #4b5563; margin-bottom: 4mm; }
.party { margin-bottom: 6mm; }
ol.clauses { padding-left: 6mm; margin: 0; }
ol.clauses li { margin-bottom: 4mm; page-break-inside: avoid; }
ol.clauses h2 { font-size: 11pt; margin: 0 0 1mm; }
.signatures { display: flex; gap: 10mm; margin-top: 12mm; page-break-inside: avoid; }
.signature { flex: 1; border: 1px solid #e5e7eb; padding: 4mm; }
.line { border-bottom: 1px solid #9ca3af; height: 14mm; margin-bottom: 1mm; }
.caption { font-size: 9pt; color: #4b5563; }`;

/** Escaped text with each line break kept. */
const lines = (text: string) => esc(text).replace(/\r?\n/g, '<br>');

export function renderContractHtml(view: ContractRenderView): string {
  const clauses = view.clauses
    .map((c) => `<li><h2>${esc(c.title)}</h2><div>${lines(c.body)}</div></li>`)
    .join('');
  const box = (label: string) =>
    `<div class="signature"><div class="caption">${esc(label)}</div><div class="line"></div>` +
    `<div class="caption">Signature</div>` +
    (view.signature.showDate ? `<div class="line"></div><div class="caption">Date</div>` : '') +
    `</div>`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(view.title)}</title>` +
    `<style>${CSS}</style></head><body>` +
    (view.sample ? `<div class="mark">Sample</div>` : '') +
    `<div class="issuer">${esc(view.issuerLegalName)}</div>` +
    `<h1>${esc(view.title)}</h1>` +
    `<div class="ref">Contract ${esc(view.number)} · Version ${view.versionNo}</div>` +
    `<div class="party">With ${esc(view.customerLegalName)}</div>` +
    `<ol class="clauses">${clauses}</ol>` +
    `<div class="signatures">${box(view.signature.companySignatoryLabel)}${box(view.signature.customerAcceptanceLabel)}</div>` +
    `</body></html>`
  );
}

/**
 * The file name of a contract PDF. Document numbers carry the fiscal year as `2083/84`, and the documents module takes
 * a bare file name only, so each `/` becomes `-`: CON-2083/84-00001 version 2 is CON-2083-84-00001-v2.pdf.
 */
export function contractPdfFilename(number: string, versionNo: number): string {
  return `${number.replaceAll('/', '-')}-v${versionNo}.pdf`;
}
