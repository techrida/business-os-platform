import { type PayablesAgingDto, type PayablesAgingBuckets, type Currency } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';

import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import { isZeroAmount } from '../../receivables/_lib/aging';
import { PAYABLE_AGING_BUCKETS, PAYABLE_BUCKET_LABEL } from '../_lib/payables-aging';
import styles from './aging.module.css';

/**
 * The payables aging, as one table: the five bands, the open total, the vendor's advances and the NPR total per row,
 * then one NPR total per band. Every figure is the server's own string; nothing here adds a row or a currency up.
 */
export function PayablesAgingTable({
  report,
  numberSystems,
}: {
  report: PayablesAgingDto;
  numberSystems: NumberSystems;
}) {
  /** One server amount: a zero steps back so the bands that hold money stand out. */
  const Amount = ({ value, currency }: { value: string; currency: Currency }) => (
    <span className={isZeroAmount(value) ? styles.zero : styles.amount}>
      {money(value, currency, numberSystems)}
    </span>
  );
  const bucketCells = (buckets: PayablesAgingBuckets, currency: Currency) =>
    PAYABLE_AGING_BUCKETS.map((bucket) => (
      <Td key={bucket} align="end" nowrap>
        <Amount value={buckets[bucket]} currency={currency} />
      </Td>
    ));

  return (
    <Table caption={`Payables aging as of ${when(report.asOf, 'date')}`} minWidth={1200}>
      <thead>
        <tr>
          <Th>Vendor</Th>
          {PAYABLE_AGING_BUCKETS.map((bucket) => (
            <Th key={bucket} align="end">
              {PAYABLE_BUCKET_LABEL[bucket]}
            </Th>
          ))}
          <Th align="end">Total open</Th>
          <Th align="end">Advances</Th>
          <Th align="end">Total open in NPR</Th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((row) => (
          <tr key={`${row.vendor.id}-${row.currency}`}>
            <Td>
              <CellTitle
                title={
                  <Link href={`/payables/vendors/${encodeURIComponent(row.vendor.id)}`}>
                    {row.vendor.name}
                  </Link>
                }
                meta={row.currency}
              />
            </Td>
            {bucketCells(row.buckets, row.currency)}
            <Td align="end" nowrap>
              <Amount value={row.totalOpen} currency={row.currency} />
            </Td>
            <Td align="end" nowrap>
              <Amount value={row.advances} currency={row.currency} />
            </Td>
            <Td align="end" nowrap>
              <Amount value={row.totalOpenNpr} currency="NPR" />
            </Td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <Th scope="row">Total in NPR</Th>
          {PAYABLE_AGING_BUCKETS.map((bucket) => (
            <Td key={bucket} align="end" nowrap>
              <Amount value={report.totalsNpr[bucket]} currency="NPR" />
            </Td>
          ))}
          <Td />
          <Td />
          <Td />
        </tr>
      </tfoot>
    </Table>
  );
}
