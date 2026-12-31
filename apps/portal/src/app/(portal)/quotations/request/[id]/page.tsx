import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import styles from '@/components/portal/page.module.css';
import { QuoteRequestForm } from '@/components/portal/quote-request-form';
import type { QuoteRequestLineDraft } from '@/components/portal/quote-request-model';
import { ApiError } from '@/lib/api';
import { getPortalQuoteRequest, listPortalQuoteRequestCatalog } from '@/lib/api-quote-requests';
import { getPortalDisplay } from '@/lib/portal-display';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Edits an open quote request. A closed one shows a read-only notice explaining it cannot be edited. */
export default async function EditQuoteRequestPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const returnTo = `/auth/login?returnTo=${encodeURIComponent(`/quotations/request/${id}`)}`;

  const session = await getSession();
  if (!session) redirect(returnTo);
  if (session.orgKind !== 'customer') redirect('/vendor');

  const check = await portalGrantCheck(session);
  if (check !== null && !check('portal.quotation.respond')) {
    return (
      <main className={styles.main}>
        <p className={styles.back}>
          <Link href="/quotations">← Your quotations</Link>
        </p>
        <Alert tone="info" role="status">
          Your account can view quotations but cannot edit quote requests. Ask your company&rsquo;s
          portal administrator if you need to.
        </Alert>
      </main>
    );
  }

  let request;
  try {
    request = await getPortalQuoteRequest(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(returnTo);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }

  const displayPromise = getPortalDisplay(session);
  if (request.status !== 'requested') {
    const reason =
      request.status === 'quoted'
        ? `${request.requestNumber} has already been turned into a quotation, so it can no longer be edited.`
        : request.status === 'dismissed'
          ? `${request.requestNumber} was closed by our team, so it can no longer be edited.`
          : `${request.requestNumber} can no longer be edited.`;
    return (
      <main className={styles.main}>
        <p className={styles.back}>
          <Link href="/quotations">← Your quotations</Link>
        </p>
        <Alert tone="info" role="status" title="This quote request can no longer be edited">
          {reason}
        </Alert>
      </main>
    );
  }

  let catalog;
  try {
    catalog = await listPortalQuoteRequestCatalog(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(returnTo);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }

  const lines: QuoteRequestLineDraft[] = request.lines.map((line, index) => ({
    key: `line-${index + 1}`,
    itemText: line.itemName,
    catalogItemId: line.catalogItemId,
    quantity: line.quantity,
  }));

  return (
    <main className={styles.main}>
      <p className={styles.back}>
        <Link href="/quotations">← Your quotations</Link>
      </p>
      <div className={styles.head}>
        <h1 className={styles.title}>Edit quote request</h1>
        <p className={styles.lede}>
          Change the items, quantities or notes for {request.requestNumber}. Our team will see the
          updated request before preparing your quotation.
        </p>
      </div>
      <QuoteRequestForm
        catalog={catalog}
        display={await displayPromise}
        editing={{ requestId: request.id, lines, notes: request.notes ?? '' }}
      />
    </main>
  );
}
