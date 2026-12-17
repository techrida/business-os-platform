import type { NumberSystems } from '@bos/locale';
import type { VatReturnFigures, TaxReturnTieOut } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Table, Td, Th } from '@/components/ui/table';

import { poMoney } from '../../../../procurement/orders/_lib/model';

export function VatReturnFiguresTable(props: {
  figures: VatReturnFigures;
  tieOut: TaxReturnTieOut | null;
  paidNpr: string;
  numberSystems: NumberSystems;
}): ReactNode {
  const { figures, tieOut, paidNpr, numberSystems } = props;
  const money = (value: string) => poMoney(value, 'NPR', numberSystems);
  const bf = new Dec(figures.broughtForwardNpr);
  const adjustments = bf.gt(0) ? bf.negated().toFixed(2) : '0.00';
  const carriesCredit = new Dec(figures.carryForwardNpr).gt(0);
  const ledgerAgrees =
    tieOut !== null &&
    tieOut.ledgerOutputVatNpr === figures.outputVatNpr &&
    tieOut.ledgerInputVatNpr === figures.inputVatNpr;
  return (
    <>
      <Table caption="VAT return" minWidth={360}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th align="end">Amount</Th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <Td>Output VAT</Td>
            <Td align="end" nowrap>
              {money(figures.outputVatNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Input VAT</Td>
            <Td align="end" nowrap>
              {money(figures.inputVatNpr)}
            </Td>
          </tr>
          <tr>
            <Td>
              <span>Adjustments</span>
              <br />
              <small>Credit brought forward from the previous month</small>
            </Td>
            <Td align="end" nowrap>
              {bf.gt(0) ? `-${money(figures.broughtForwardNpr)}` : money(adjustments)}
            </Td>
          </tr>
          <tr>
            <Td>
              <strong>Amount payable</strong>
            </Td>
            <Td align="end" nowrap>
              <strong>{money(figures.netPayableNpr)}</strong>
            </Td>
          </tr>
          {carriesCredit ? (
            <tr>
              <Td>Credit carried forward</Td>
              <Td align="end" nowrap>
                {money(figures.carryForwardNpr)}
              </Td>
            </tr>
          ) : null}
          <tr>
            <Td>Paid</Td>
            <Td align="end" nowrap>
              {money(paidNpr)}
            </Td>
          </tr>
        </tbody>
      </Table>
      <Table caption="Details" minWidth={360}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th align="end">Amount</Th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <Td>Taxable sales</Td>
            <Td align="end" nowrap>
              {money(figures.salesTaxableNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Exempt sales</Td>
            <Td align="end" nowrap>
              {money(figures.salesExemptNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Export sales</Td>
            <Td align="end" nowrap>
              {money(figures.salesExportNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Taxable purchases</Td>
            <Td align="end" nowrap>
              {money(figures.purchasesTaxableNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Exempt purchases</Td>
            <Td align="end" nowrap>
              {money(figures.purchasesExemptNpr)}
            </Td>
          </tr>
          <tr>
            <Td>Imports</Td>
            <Td align="end" nowrap>
              {money(figures.importsTaxableNpr)}
            </Td>
          </tr>
          <tr>
            <Td>VAT on credit notes</Td>
            <Td align="end" nowrap>
              {money(figures.creditNotesVatNpr)}
            </Td>
          </tr>
          <tr>
            <Td>VAT on debit notes</Td>
            <Td align="end" nowrap>
              {money(figures.debitNotesVatNpr)}
            </Td>
          </tr>
        </tbody>
      </Table>
      {tieOut !== null ? (
        <>
          <p>
            Ledger: output VAT {tieOut.ledgerOutputVatNpr}, input VAT {tieOut.ledgerInputVatNpr}
          </p>
          {ledgerAgrees ? (
            <p>The ledger agrees with the return.</p>
          ) : (
            <Alert tone="warning">
              The ledger differs from the return. Check the posting exceptions before filing.
            </Alert>
          )}
        </>
      ) : (
        <p>The books are not set up, so there is no ledger to compare.</p>
      )}
    </>
  );
}
