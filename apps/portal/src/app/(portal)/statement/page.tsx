import { kathmanduDateString } from '@bos/locale';
import { notFound, redirect } from 'next/navigation';

import { billingTabs } from '@/components/portal/billing-tabs';
import styles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { ApiError } from '@/lib/api';
import { getPortalStatementStatus } from '@/lib/api.billing';
import { getSession } from '@/lib/session';

import { StatementForm } from './_components/statement-form';

export const dynamic = 'force-dynamic';

const LOGIN = '/auth/login?returnTo=%2Fstatement';

/**
 * The customer's own statement of account (P7 C26). It exists only while the company offers it: the switch is off by
 * default, and the API answers `enabled: false` so the page is hidden as not found (no existence leak).
 */
export default async function StatementPage(): Promise<React.JSX.Element> {
  const session = await getSession();
  if (!session) redirect(LOGIN);

  let status;
  try {
    status = await getPortalStatementStatus(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(LOGIN);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }
  if (!status.enabled) notFound();

  return (
    <main className={styles.main}>
      <PortalTabs label="Billing" tabs={billingTabs({ statement: true })} />
      <div className={styles.head}>
        <h1 className={styles.title}>Statement</h1>
        <p className={styles.lede}>Download your statement of account for a period, as a PDF.</p>
      </div>
      <StatementForm today={kathmanduDateString(new Date())} />
    </main>
  );
}
