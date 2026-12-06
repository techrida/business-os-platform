// The printable contract HTML (C14): every clause and both signature labels, and every value escaped.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/contracts/render/contract-html.test.ts
import { mkdirSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { type ContractRenderView, contractPdfFilename, renderContractHtml } from './contract-html';

const view = (over: Partial<ContractRenderView> = {}): ContractRenderView => ({
  number: 'CON-2083/84-00001',
  title: 'Inventory system rollout',
  versionNo: 1,
  issuerLegalName: 'Techrida Pvt. Ltd.',
  customerLegalName: 'Himal Traders Pvt. Ltd.',
  clauses: [
    { title: 'Scope of work', body: 'Supply and install\nthe inventory system' },
    { title: 'Payment', body: 'NPR 10,37,001.00 in two parts' },
  ],
  signature: {
    companySignatoryLabel: 'For Techrida Pvt. Ltd.',
    customerAcceptanceLabel: 'For the customer',
    showDate: true,
  },
  sample: false,
  ...over,
});

describe('renderContractHtml', () => {
  it('P7 the HTML holds every clause and both signature labels', () => {
    const html = renderContractHtml(view());
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('Scope of work');
    expect(html).toContain('Payment');
    expect(html).toContain('Contract CON-2083/84-00001 · Version 1');
    expect(html).toContain('For Techrida Pvt. Ltd.');
    expect(html).toContain('For the customer');
    expect(html).toContain('Supply and install<br>the inventory system');
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    expect(html).not.toContain('Sample');
    // Evidence for the unit report (plan section 8b): the HTML a contract PDF is made from.
    const evidence = process.env.C14_EVIDENCE_DIR;
    if (evidence !== undefined) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(`${evidence}/p7-contract.html`, html);
    }
  });

  it('marks a preview as a sample', () => {
    expect(renderContractHtml(view({ sample: true }))).toContain('Sample');
  });

  it('P8 every value is escaped', () => {
    const html = renderContractHtml(
      view({
        title: '<b>T</b>',
        clauses: [{ title: '<i>x</i>', body: '<script>x</script>' }],
        signature: {
          companySignatoryLabel: '<u>',
          customerAcceptanceLabel: '"q"',
          showDate: false,
        },
      }),
    );
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>x');
    expect(html).not.toContain('<b>T</b>');
    expect(html).not.toContain('<i>x</i>');
    expect(html).not.toContain('<u>');
  });
});

describe('contractPdfFilename', () => {
  it('turns the fiscal-year slash into a dash', () => {
    expect(contractPdfFilename('CON-2083/84-00001', 2)).toBe('CON-2083-84-00001-v2.pdf');
  });
});
