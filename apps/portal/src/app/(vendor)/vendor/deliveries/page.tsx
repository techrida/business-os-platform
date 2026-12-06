import { randomUUID } from 'node:crypto';

import type { VendorDeliveryNoticeStatus } from '@bos/contracts';
import { notFound, redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import pageStyles from '@/components/portal/page.module.css';
import { Badge } from '@/components/ui/badge';
import { Button, LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import vendorStyles from '@/components/vendor/vendor.module.css';
import { VendorNoAccess } from '@/components/vendor/vendor-no-access';
import { getVendorOnboarding } from '@/lib/api.vendor';
import { listVendorDeliveryNotices } from '@/lib/api.vendor-delivery-notices';
import { getSession } from '@/lib/session';

import { loadVendor } from '../load';
import { withdrawNoticeAction } from './actions';

export const dynamic = 'force-dynamic';

const HERE = '/vendor/deliveries';

const STATUS: Record<
  VendorDeliveryNoticeStatus,
  { label: string; tone: 'info' | 'success' | 'neutral' }
> = {
  submitted: { label: 'Sent', tone: 'info' },
  received: { label: 'Received', tone: 'success' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

const MESSAGE: Record<string, { tone: 'success' | 'error'; text: string }> = {
  sent: { tone: 'success', text: 'Delivery notice sent.' },
  withdrawn: { tone: 'success', text: 'Delivery notice withdrawn.' },
  refused: { tone: 'error', text: 'This delivery notice can no longer be withdrawn.' },
};

/**
 * The delivery notices the vendor sent (unit S08), newest first. Only a vendor with full access gets the link to send
 * one; a sent notice can be withdrawn until a receipt starts from it. The withdraw confirm is a disclosure, so it
 * needs no script.
 */
export default async function DeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string | string[]; withdraw?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect(`/auth/login?returnTo=${encodeURIComponent(HERE)}`);

  const [result, capability] = await Promise.all([
    loadVendor(() => listVendorDeliveryNotices(session), HERE),
    getVendorOnboarding(session).then(
      (view) => view.capability,
      () => null,
    ),
  ]);
  if (result.kind === 'forbidden') return <VendorNoAccess />;
  if (result.kind === 'missing') notFound();

  const { sent, withdraw } = await searchParams;
  const message =
    sent === '1' ? MESSAGE.sent : typeof withdraw === 'string' ? MESSAGE[withdraw] : undefined;
  const full = capability === 'full';

  return (
    <main className={pageStyles.main}>
      <div className={pageStyles.head}>
        <h1 className={pageStyles.title}>Deliveries</h1>
        <p className={pageStyles.lede}>The delivery notices you sent, per purchase order.</p>
      </div>
      {message === undefined ? null : (
        <Alert tone={message.tone} role="status">
          {message.text}
        </Alert>
      )}
      <div className={vendorStyles.section}>
        {full ? (
          <div className={vendorStyles.download}>
            <LinkButton href="/vendor/deliveries/new">Tell us about a delivery</LinkButton>
          </div>
        ) : null}
        {result.data.length === 0 ? (
          <EmptyState title="No delivery notices yet" icon="receipt">
            When you send goods against one of your purchase orders, tell us here.
          </EmptyState>
        ) : (
          <div className={vendorStyles.tableFrame}>
            <table className={vendorStyles.table}>
              <caption className={vendorStyles.visuallyHidden}>Your delivery notices</caption>
              <thead>
                <tr>
                  <th scope="col">Purchase order</th>
                  <th scope="col">Challan</th>
                  <th scope="col">Dispatched</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className={vendorStyles.visuallyHidden}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.data.map((n) => {
                  const look = STATUS[n.status];
                  return (
                    <tr key={n.id}>
                      <th scope="row">{n.purchaseOrderNumber}</th>
                      <td className={vendorStyles.description}>{n.vendorReference}</td>
                      <td className={vendorStyles.nowrap}>{n.dispatchedOn}</td>
                      <td>
                        <Badge tone={look.tone}>{look.label}</Badge>
                      </td>
                      <td>
                        {n.status === 'submitted' && full ? (
                          <details>
                            <summary>Withdraw</summary>
                            <form noValidate action={withdrawNoticeAction}>
                              <input type="hidden" name="id" value={n.id} />
                              <input type="hidden" name="idempotencyKey" value={randomUUID()} />
                              <p>Withdraw this delivery notice?</p>
                              <Button type="submit" variant="secondary">
                                Withdraw
                              </Button>
                            </form>
                          </details>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
