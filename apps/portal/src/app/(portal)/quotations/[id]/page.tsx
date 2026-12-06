import { randomUUID } from 'node:crypto';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { AddEvidencePanel } from '@/components/portal/add-evidence-panel';
import { Alert } from '@/components/portal/alert';
import styles from '@/components/portal/page.module.css';
import { QuotationClosed } from '@/components/portal/quotation-closed';
import { isQuotationClosed } from '@/lib/quotation-closed';
import { QuotationNextStep } from '@/components/portal/quotation-next-step';
import {
  canRespond,
  type Respondability,
  todayInKathmandu,
} from '@/components/portal/quotation-status';
import { QuotationView } from '@/components/portal/quotation-view';
import { RespondPanel } from '@/components/portal/respond-panel';
import { ApiError, getPortalQuotation } from '@/lib/api';
import { displayFormat } from '@/lib/display';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESPONDED: Record<string, string> = {
  accepted: 'Thank you. Your acceptance is recorded.',
  rejected: 'Your response is recorded. Thank you for letting us know.',
  evidence: 'Thank you. We received your documents.',
};

const NO_RESPOND =
  'Your account can view this quotation but cannot accept or reject it. Ask the person who sent it if you need to respond.';

/**
 * One quotation for the signed-in customer. A bad id, a 404 and a 403 all show the same "Quotation
 * not found" (not-found.tsx): the customer must not learn whether someone else's quotation, or a
 * draft, exists. The API filters by the session's party; the strict view schema is the second wall.
 */
export default async function QuotationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ responded?: string | string[] }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const returnTo = `/auth/login?returnTo=${encodeURIComponent(`/quotations/${id}`)}`;

  const session = await getSession();
  if (!session) redirect(returnTo);

  const grants = portalGrantCheck(session);
  let view;
  try {
    view = await getPortalQuotation(session, id);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) notFound();
    if (err instanceof ApiError && err.status === 401) redirect(returnTo);
    // A sent quotation the company cancelled (a Lost deal): say so, since the customer got the link by mail.
    if (isQuotationClosed(err)) return <QuotationClosed />;
    throw err;
  }
  const check = await grants;

  const today = todayInKathmandu();
  const respondability: Respondability =
    check !== null && !check('portal.quotation.respond') && canRespond(view, today).open
      ? { open: false, expired: false, reason: NO_RESPOND }
      : canRespond(view, today);
  const { responded } = await searchParams;
  // Only when the status agrees: the query string alone is not proof, and anyone can send the link.
  const confirmation =
    typeof responded === 'string' &&
    (responded === view.status || (responded === 'evidence' && view.status === 'accepted'))
      ? RESPONDED[responded]
      : undefined;
  const evidenceNeeded = view.evidenceNeeded ?? [];

  return (
    <main className={styles.main}>
      <p className={styles.back}>
        <Link href="/quotations">← Your quotations</Link>
      </p>
      {confirmation ? (
        <Alert tone="success" role="status" className={styles.confirmation}>
          {confirmation}
        </Alert>
      ) : null}
      {view.status === 'accepted' && view.afterAcceptance ? (
        <QuotationNextStep after={view.afterAcceptance} className={styles.confirmation} />
      ) : null}
      {view.status === 'accepted' &&
      view.afterAcceptance?.status === 'pending' &&
      evidenceNeeded.length > 0 ? (
        <AddEvidencePanel
          quotationId={view.id}
          idempotencyKey={randomUUID()}
          kinds={evidenceNeeded}
          reloadHref={`/quotations/${view.id}`}
        />
      ) : null}
      <QuotationView
        view={view}
        today={today}
        respond={
          <RespondPanel
            quotationId={view.id}
            respondability={respondability}
            acceptKey={randomUUID()}
            rejectKey={randomUUID()}
            summary={`${view.number} Rev ${view.revisionNo} for ${displayFormat(view.display).money(view.totals.total, view.currency)}`}
            reloadHref={`/quotations/${view.id}`}
            evidenceNeeded={evidenceNeeded}
          />
        }
      />
    </main>
  );
}
