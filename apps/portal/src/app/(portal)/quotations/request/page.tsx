import Link from 'next/link';
import { redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import styles from '@/components/portal/page.module.css';
import { QuoteRequestForm } from '@/components/portal/quote-request-form';
import { ApiError } from '@/lib/api';
import { listPortalQuoteRequestCatalog } from '@/lib/api-quote-requests';
import { getPortalDisplay } from '@/lib/portal-display';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** The customer's request-a-quote form: catalogue items with read-only rates, or free-text custom items. */
export default async function RequestQuotePage() {
  const session = await getSession();
  if (!session) redirect('/auth/login?returnTo=%2Fquotations%2Frequest');
  if (session.orgKind !== 'customer') redirect('/vendor');

  const check = await portalGrantCheck(session);
  if (check !== null && !check('portal.quotation.respond')) {
    return (
      <main className={styles.main}>
        <p className={styles.back}>
          <Link href="/quotations">← Your quotations</Link>
        </p>
        <Alert tone="info" role="status">
          Your account can view quotations but cannot request one. Ask your company&rsquo;s portal
          administrator if you need to.
        </Alert>
      </main>
    );
  }

  const display = getPortalDisplay(session);
  let catalog;
  try {
    catalog = await listPortalQuoteRequestCatalog(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      redirect('/auth/login?returnTo=%2Fquotations%2Frequest');
    }
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }

  return (
    <main className={styles.main}>
      <p className={styles.back}>
        <Link href="/quotations">← Your quotations</Link>
      </p>
      <div className={styles.head}>
        <h1 className={styles.title}>Request a quote</h1>
        <p className={styles.lede}>
          Choose items from your catalogue or type your own, tell us how many you need, and submit
          your request. Our team will prepare a quotation for you.
        </p>
      </div>
      <QuoteRequestForm catalog={catalog} display={await display} />
    </main>
  );
}
