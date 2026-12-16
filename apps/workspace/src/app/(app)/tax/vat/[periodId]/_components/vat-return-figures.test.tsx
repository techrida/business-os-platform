// @vitest-environment jsdom
import { DEFAULT_NUMBER_SYSTEMS, type NumberSystems } from '@bos/locale';
import type { TaxReturnFigures } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { VatReturnFiguresTable } from './vat-return-figures';

const figures: TaxReturnFigures = {
  salesTaxableNpr: '1000.00',
  salesExemptNpr: '0.00',
  salesExportNpr: '0.00',
  outputVatNpr: '130.00',
  purchasesTaxableNpr: '900.00',
  purchasesExemptNpr: '0.00',
  importsTaxableNpr: '0.00',
  inputVatNpr: '117.00',
  creditNotesVatNpr: '0.00',
  debitNotesVatNpr: '0.00',
  broughtForwardNpr: '20.00',
  netPayableNpr: '0.00',
  carryForwardNpr: '7.00',
};
const ns = DEFAULT_NUMBER_SYSTEMS as NumberSystems;

describe('W3 shows the four figures, the carried credit and the ledger line', () => {
  it('renders the labels, the carried credit and the ledger warning', () => {
    const html = renderToStaticMarkup(
      <VatReturnFiguresTable
        figures={figures}
        tieOut={{ ledgerOutputVatNpr: '130.00', ledgerInputVatNpr: '100.00' }}
        paidNpr="0.00"
        numberSystems={ns}
      />,
    );
    for (const label of [
      'Output VAT',
      'Input VAT',
      'Adjustments',
      'Amount payable',
      'Credit carried forward',
    ])
      expect(html).toContain(label);
    expect(html).toContain(
      'The ledger differs from the return. Check the posting exceptions before filing.',
    );
  });

  it('says the books are not set up when there is no tie-out', () => {
    const html = renderToStaticMarkup(
      <VatReturnFiguresTable figures={figures} tieOut={null} paidNpr="0.00" numberSystems={ns} />,
    );
    expect(html).toContain('The books are not set up, so there is no ledger to compare.');
  });
});
