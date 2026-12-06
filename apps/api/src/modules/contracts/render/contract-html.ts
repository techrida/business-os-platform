// The printable HTML of a contract version (C14): one self-contained A4 page set with the frozen clauses and the
// signature block, turned into a PDF by Gotenberg in the worker. Pure, so the render job and the template preview
// share it. Every value is escaped here: renderMerge does not escape.

export interface ContractRenderView {
  number: string;
  title: string;
  versionNo: number;
  issuerLegalName: string;
  customerLegalName: string;
  clauses: readonly { title: string; body: string }[];
  signature: { companySignatoryLabel: string; customerAcceptanceLabel: string; showDate: boolean };
  /** For a preview: a "Sample" mark on top. */
  sample: boolean;
}

export function renderContractHtml(_view: ContractRenderView): string {
  throw new Error('not implemented');
}
