// Payslip HTML page (P7 unit F31, U2): every text is escaped, money has lakh grouping and the page loads nothing.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/payslip-html.test.ts
import { describe, expect, it } from 'vitest';

import { payslipPdfFilename, renderPayslipHtml, type PayslipView } from './payslip-html';

const view = (overrides: Partial<PayslipView> = {}): PayslipView => ({
  companyLegalName: 'Acme & Co',
  employeeName: '<script>x</script>',
  employeeNo: 'E-001',
  periodName: 'Shrawan 2082',
  periodStart: '2026-07-17',
  periodEnd: '2026-08-16',
  earnings: [{ code: 'BASIC', name: 'Basic salary', amount: '150000.00' }],
  deductions: [{ code: 'TAX', name: 'Tax', amount: '5000.00' }],
  employerContributions: [],
  gross: '150000.00',
  totalDeductions: '5000.00',
  net: '145000.00',
  ...overrides,
});

describe('payslip HTML', () => {
  it('U2 the payslip page escapes text and loads nothing', () => {
    const html = renderPayslipHtml(view());
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('Net pay');
    expect(html).toContain('1,50,000.00');
    expect(html).toContain("default-src 'none'");
    expect(html.toLowerCase()).not.toContain('http');
    expect(html.toLowerCase()).not.toContain('<img');
    expect(html.toLowerCase()).not.toContain('<link');
    expect(html).not.toContain('Employer contributions');
    expect(payslipPdfFilename('Shrawan 2082')).toBe('payslip-shrawan-2082.pdf');
    expect(payslipPdfFilename('***')).toBe('payslip.pdf');
  });
});
