import type { StockMovementRow } from '@bos/contracts';
import Link from 'next/link';

import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import {
  MOVEMENT_TYPE_LABEL,
  documentHref,
  documentText,
  quantityText,
} from '../../stock/_lib/model';

export interface MovementLedgerProps {
  rows: readonly StockMovementRow[];
  showBalance: boolean;
  showValue: boolean;
}

/** One table of stock movements, newest posting first. Server-safe: no hooks. */
export function MovementLedger({
  rows,
  showBalance,
  showValue,
}: MovementLedgerProps): React.JSX.Element {
  const minWidth = 880 + (showBalance ? 100 : 0) + (showValue ? 100 : 0);
  return (
    <Table caption="Stock movements" minWidth={minWidth}>
      <thead>
        <tr>
          <Th>Date</Th>
          <Th>Type</Th>
          <Th>Document</Th>
          <Th>Item</Th>
          <Th align="end">In</Th>
          <Th align="end">Out</Th>
          <Th>Location</Th>
          <Th>By</Th>
          {showValue ? <Th align="end">Value</Th> : null}
          {showBalance ? <Th align="end">Balance</Th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const negative = row.quantity.startsWith('-');
          const moved = quantityText(negative ? row.quantity.slice(1) : row.quantity);
          const place =
            row.warehouseCode !== null && row.locationCode !== null
              ? `${row.warehouseCode} ${row.locationCode}`
              : '';
          return (
            <tr key={row.id}>
              <Td nowrap>{when(row.occurredOn, 'date')}</Td>
              <Td>{MOVEMENT_TYPE_LABEL[row.movementType]}</Td>
              <Td>
                <Link href={documentHref(row.sourceType, row.sourceId)}>{documentText(row)}</Link>
              </Td>
              <Td>
                <CellTitle title={row.itemCode} meta={row.itemName} />
              </Td>
              <Td align="end" nowrap>
                {!negative && moved !== '0' ? moved : null}
              </Td>
              <Td align="end" nowrap>
                {negative && moved !== '0' ? moved : null}
              </Td>
              <Td>
                {row.batchNo !== null ? (
                  <CellTitle title={place} note={`Batch ${row.batchNo}`} />
                ) : (
                  place
                )}
              </Td>
              <Td>{row.createdByName}</Td>
              {showValue ? (
                <Td align="end" nowrap>
                  {money(row.valueNpr ?? '0.00')}
                </Td>
              ) : null}
              {showBalance ? (
                <Td align="end" nowrap>
                  {quantityText(row.runningQuantity ?? '0')}
                </Td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
