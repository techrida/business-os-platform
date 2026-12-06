import { randomUUID } from 'node:crypto';

import type { VendorDeliveryOrderLines } from '@bos/contracts';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import pageStyles from '@/components/portal/page.module.css';
import { todayInKathmandu } from '@/components/portal/quotation-status';
import { VendorNoAccess } from '@/components/vendor/vendor-no-access';
import { listVendorPurchaseOrders } from '@/lib/api.vendor';
import { getVendorDeliveryOrderLines } from '@/lib/api.vendor-delivery-notices';

import { loginUrl, vendorSession } from '../../_upload/action-kit';
import styles from '../../_upload/upload.module.css';
import { isUuid, loadVendor } from '../../load';
import { DeliveryNoticeForm } from './delivery-notice-form';

export const dynamic = 'force-dynamic';

const HERE = '/vendor/deliveries/new';

/** The order statuses a delivery notice can be sent against (OPEN_FOR_DELIVERY on the API). */
const OPEN = ['issued', 'partially_received'];

/**
 * Tell us about a delivery (unit S08). The orders are the vendor's own open ones, read from the API; `?po=` picks one
 * up front and loads its lines; the form fetches the lines of any order chosen later in place.
 */
export default async function NewDeliveryNoticePage({
  searchParams,
}: {
  searchParams: Promise<{ po?: string | string[] }>;
}) {
  const session = await vendorSession(HERE);
  if (!session) redirect(loginUrl(HERE));

  const orders = await loadVendor(() => listVendorPurchaseOrders(session), HERE);
  if (orders.kind === 'forbidden') return <VendorNoAccess />;
  if (orders.kind === 'missing') notFound();
  const open = orders.data
    .filter((o) => OPEN.includes(o.status))
    .map((o) => ({ id: o.id, label: o.number }));

  const { po } = await searchParams;
  let chosen = typeof po === 'string' && isUuid(po) && open.some((o) => o.id === po) ? po : '';
  let lines: VendorDeliveryOrderLines['lines'] = [];
  if (chosen !== '') {
    const picked = chosen;
    const loaded = await loadVendor(() => getVendorDeliveryOrderLines(session, picked), HERE);
    if (loaded.kind === 'forbidden') return <VendorNoAccess />;
    // An order whose lines cannot be read is not chosen up front, so it never looks like an order with no lines.
    if (loaded.kind === 'ok') lines = loaded.data.lines;
    else chosen = '';
  }
  const key = randomUUID();

  return (
    <main className={pageStyles.main}>
      <div className={pageStyles.head}>
        <h1 className={pageStyles.title}>Tell us about a delivery</h1>
        <p className={pageStyles.lede}>
          Send the challan and photos of goods you have dispatched against one of your orders.
        </p>
      </div>
      {open.length === 0 ? (
        <p>You have no open purchase orders to deliver against.</p>
      ) : (
        <DeliveryNoticeForm
          key={key}
          idempotencyKey={key}
          today={todayInKathmandu()}
          orders={open}
          orderId={chosen}
          lines={lines}
        />
      )}
      <p className={styles.back}>
        <Link href="/vendor/deliveries">Back to deliveries</Link>
      </p>
    </main>
  );
}
