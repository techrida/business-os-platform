// Renders one payslip as a self-contained HTML page for Gotenberg (P7 unit F31). Inline CSS only, no external URL,
// script, image or font file; every text is escaped. The full page is one employee's result in one run.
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
/** The full HTML page for Gotenberg. Every text is escaped; no URL, script, image or font file. */
export function renderPayslipHtml(view: PayslipView): string {
  void view;
  throw new Error('not implemented');
}
/** `payslip-<period name in lower case, every run of other characters as one '-'>.pdf`; `payslip.pdf` when that is empty. */
export function payslipPdfFilename(periodName: string): string {
  void periodName;
  throw new Error('not implemented');
}
