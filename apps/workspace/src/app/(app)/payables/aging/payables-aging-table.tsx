import { AGING_BUCKETS } from '@bos/contracts';
import type { PayablesAgingDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';

import { Table, Td, Th, CellTitle } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import { BUCKET_LABEL, isZeroAmount } from '../../receivables/_lib/aging';
import styles from '../payables.module.css';

export function PayablesAgingTable({
  report,
  numberSystems,
}: {
  report: PayablesAgingDto;
  numberSystems: NumberSystems;
}) {
  const amount = (value: string, currency: PayablesAgingDto['rows'][number]['currency']) => (
    <span className={isZeroAmount(value) ? styles.quiet : undefined}>
      {money(value, currency, numberSystems)}
    </span>
  );
  return (
    <Table caption={`Payables aging as of ${when(report.asOf, 'date')}`} minWidth={1200}>
      <thead>
        <tr>
          <Th>Vendor</Th>
          {AGING_BUCKETS.map((b) => (
            <Th key={b} align="end">
              {BUCKET_LABEL[b]}
            </Th>
          ))}
          <Th align="end">Total open</Th>
          <Th align="end">Advances</Th>
          <Th align="end">Total open in NPR</Th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((r) => (
          <tr key={`${r.vendor.id}:${r.currency}`}>
            <Td>
              <CellTitle
                title={
                  <Link href={`/payables/vendors/${encodeURIComponent(r.vendor.id)}`}>
                    {r.vendor.name}
                  </Link>
                }
                meta={r.currency}
              />
            </Td>
            {AGING_BUCKETS.map((b) => (
              <Td key={b} align="end">
                {amount(r.buckets[b], r.currency)}
              </Td>
            ))}
            <Td align="end">{amount(r.totalOpen, r.currency)}</Td>
            <Td align="end">{amount(r.advances, r.currency)}</Td>
            <Td align="end">{amount(r.totalOpenNpr, 'NPR')}</Td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <Th scope="row">Total in NPR</Th>
          {AGING_BUCKETS.map((b) => (
            <Td key={b} align="end">
              {amount(report.totalsNpr[b], 'NPR')}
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
