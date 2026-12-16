import type { NumberSystems } from '@bos/locale';
import type { ReactElement } from 'react';

import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { VendorBill } from '@/lib/api-payables';

import { poMoney } from '../../../../procurement/orders/_lib/model';
import styles from '../../../payables.module.css';

export function StockMatchRows({
  bill,
  numberSystems,
}: {
  bill: VendorBill;
  numberSystems: NumberSystems;
}): ReactElement | null {
  const rows = bill.lines.filter((l) => l.stockMatched && l.stockMatch !== null);
  if (rows.length === 0) return null;
  return (
    <Panel
      title="Stock receipts"
      description="What each stock line cleared from its receipts, and where the difference went."
    >
      <Table caption="Stock lines" minWidth={640}>
        <thead>
          <tr>
            <Th align="end">#</Th>
            <Th align="end">Cleared from receipts</Th>
            <Th align="end">Added to stock value</Th>
            <Th align="end">Price difference</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => {
            const match = l.stockMatch;
            if (match === null) return null;
            return (
              <tr key={l.id}>
                <Td align="end" nowrap>
                  {l.lineNo}
                </Td>
                <Td align="end" nowrap>
                  <span className={styles.numeric}>
                    {poMoney(match.grniClearedNpr, 'NPR', numberSystems)}
                  </span>
                </Td>
                <Td align="end" nowrap>
                  <span className={styles.numeric}>
                    {poMoney(match.varianceToStockNpr, 'NPR', numberSystems)}
                  </span>
                </Td>
                <Td align="end" nowrap>
                  <span className={styles.numeric}>
                    {poMoney(match.varianceToPpvNpr, 'NPR', numberSystems)}
                  </span>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Panel>
  );
}
