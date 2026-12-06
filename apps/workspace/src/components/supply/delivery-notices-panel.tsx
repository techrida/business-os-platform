import Link from 'next/link';

import type { VendorDeliveryNoticeStatus, VendorDeliveryNoticeView } from '@bos/contracts';

import { describeError } from '@/app/(app)/settings/admin-errors';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listPoDeliveryNotices } from '@/lib/api-delivery-notices';
import { requireStaffSession } from '@/lib/bff';

const TITLE = 'Delivery notices from the vendor';

const STATUS: Record<
  VendorDeliveryNoticeStatus,
  { label: string; tone: 'info' | 'success' | 'neutral' }
> = {
  submitted: { label: 'Submitted', tone: 'info' },
  received: { label: 'Received', tone: 'success' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

/**
 * The vendor's delivery notices of a purchase order (unit S08), for the PO page (S04 mounts it). Shown to people who
 * confirm receipts or issue orders; a receipt can start from a submitted notice.
 */
export async function DeliveryNoticesPanel({
  purchaseOrderId,
  can,
}: {
  purchaseOrderId: string;
  can: (permission: string) => boolean;
}) {
  const canReceive = can('procurement.receipt.confirm');
  if (!canReceive && !can('procurement.po.issue')) return null;
  const session = await requireStaffSession(`/procurement/orders/${purchaseOrderId}`);

  let notices: VendorDeliveryNoticeView[];
  try {
    notices = await listPoDeliveryNotices(session, purchaseOrderId);
  } catch (err) {
    return (
      <Panel title={TITLE}>
        <Alert tone="error">{describeError(err, 'view delivery notices')}</Alert>
      </Panel>
    );
  }

  if (notices.length === 0) {
    return (
      <Panel title={TITLE}>
        <EmptyState title="No delivery notices yet">
          The vendor can tell you about a delivery from its portal.
        </EmptyState>
      </Panel>
    );
  }

  return (
    <Panel title={TITLE}>
      <Table caption={TITLE} minWidth={640}>
        <thead>
          <tr>
            <Th>Challan</Th>
            <Th>Dispatched</Th>
            <Th>Files</Th>
            <Th>Status</Th>
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {notices.map((n) => {
            const status = STATUS[n.status];
            return (
              <tr key={n.id}>
                <Td>
                  {n.vendorReference}
                  {n.expectedOn === null ? null : (
                    <>
                      <br />
                      <small>Expected {n.expectedOn}</small>
                    </>
                  )}
                </Td>
                <Td nowrap>{n.dispatchedOn}</Td>
                <Td>
                  {n.documents.map((d) => (
                    <div key={d.documentId}>
                      {d.filename}
                      {d.scanStatus === 'clean' ? null : <small> Checking the file...</small>}
                    </div>
                  ))}
                </Td>
                <Td>
                  <Badge tone={status.tone}>{status.label}</Badge>
                </Td>
                <Td>
                  {n.status === 'submitted' && canReceive ? (
                    <Link href={`/procurement/receipts/new?po=${purchaseOrderId}&notice=${n.id}`}>
                      Start from delivery notice
                    </Link>
                  ) : null}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Panel>
  );
}
