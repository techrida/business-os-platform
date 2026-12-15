import { VENDOR_HISTORY_KIND_LABELS, type VendorHistoryRow } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

import { vendorFailure } from '../../_lib/failure';

function recordHref(row: VendorHistoryRow): string | null {
  switch (row.kind) {
    case 'rfq':
      return `/procurement/rfqs/${encodeURIComponent(row.id)}`;
    case 'purchase_order':
      return `/procurement/orders/${encodeURIComponent(row.id)}`;
    case 'receipt':
      return `/procurement/receipts/${encodeURIComponent(row.id)}`;
    case 'bill':
      return `/payables/bills/${encodeURIComponent(row.id)}`;
    case 'quotation':
      return null;
  }
}

export function VendorHistory({
  result,
  page,
  here,
  numberSystems,
}: {
  result: PromiseSettledResult<VendorHistoryRow[]>;
  page: number;
  here: string;
  numberSystems: NumberSystems;
}): React.JSX.Element {
  const newer = page > 1 ? `${here}?historyPage=${page - 1}` : undefined;
  const older =
    result.status === 'fulfilled' && result.value.length === 50
      ? `${here}?historyPage=${page + 1}`
      : undefined;

  return (
    <Panel title="History">
      {result.status === 'rejected' ? (
        (() => {
          const failure = vendorFailure(result.reason, 'load');
          return (
            <Alert
              tone={failure.status === 403 ? 'info' : 'error'}
              role={failure.status === 403 ? 'status' : 'alert'}
              title={
                failure.status === 403
                  ? 'History is not available to your roles'
                  : 'The history did not load'
              }
              actions={failure.status !== 403 ? <Link href={here}>Try again</Link> : null}
            >
              {failure.message}
            </Alert>
          );
        })()
      ) : result.value.length === 0 && page === 1 ? (
        <EmptyState title="Nothing with this vendor yet" icon="building" headingLevel={3} />
      ) : (
        <>
          <Table caption="Vendor history" minWidth={720}>
            <thead>
              <tr>
                <Th>Type</Th>
                <Th>Number</Th>
                <Th>Status</Th>
                <Th>Date</Th>
                <Th align="end">Amount (NPR)</Th>
              </tr>
            </thead>
            <tbody>
              {result.value.map((row) => {
                const href = recordHref(row);
                const status = row.status.replaceAll('_', ' ');
                return (
                  <tr key={`${row.kind}:${row.id}`}>
                    <Td>{VENDOR_HISTORY_KIND_LABELS[row.kind]}</Td>
                    <Td>
                      {row.number === null ? (
                        'Not numbered yet'
                      ) : href !== null ? (
                        <Link href={href}>{row.number}</Link>
                      ) : (
                        row.number
                      )}
                    </Td>
                    <Td>{status.charAt(0).toUpperCase() + status.slice(1)}</Td>
                    <Td nowrap>{when(row.date, 'date')}</Td>
                    <Td align="end" nowrap>
                      {row.amountNpr === null ? '-' : money(row.amountNpr, 'NPR', numberSystems)}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {newer !== undefined || older !== undefined ? (
            <nav aria-label="Vendor history pages">
              {newer !== undefined ? <Link href={newer}>Newer</Link> : null}
              {newer !== undefined && older !== undefined ? ' · ' : null}
              {older !== undefined ? <Link href={older}>Older</Link> : null}
            </nav>
          ) : null}
        </>
      )}
    </Panel>
  );
}
