import { redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import styles from '@/components/portal/page.module.css';
import { EmptyState } from '@/components/ui/empty-state';
import { ApiError, getMe } from '@/lib/api';
import {
  listPortalProjects,
  listPortalProjectMilestones,
  listPortalProjectDocuments,
} from '@/lib/api-projects';
import { listPortalSalesOrders } from '@/lib/api.billing';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession, type Session } from '@/lib/session';

import { DeliveryMilestones } from './_components/delivery-milestones';
import deliveryStyles from './_components/delivery-milestones.module.css';
import { OrderList } from './_components/order-list';

export const dynamic = 'force-dynamic';
const LOGIN = '/auth/login?returnTo=%2Fmilestones';

const FAILED = Symbol('failed');

/** A read that may fail on its own. 401 still ends the page; 403 means "nothing to show". */
async function attempt<T>(load: Promise<T>, forbidden: T): Promise<T | typeof FAILED> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
    if (error instanceof ApiError && error.status === 403) return forbidden;
    return FAILED;
  }
}

async function deliveryGroups(session: Session) {
  const projects = await attempt(listPortalProjects(session), []);
  if (projects === FAILED) return { groups: [], incomplete: true };
  const loaded = await Promise.all(
    projects.map(async (project) => {
      const [milestones, documents] = await Promise.all([
        attempt(listPortalProjectMilestones(session, project.id), []),
        attempt(listPortalProjectDocuments(session, project.id), []),
      ]);
      if (milestones === FAILED) return FAILED;
      if (milestones.length === 0) return null;
      return documents === FAILED
        ? { project, milestones, documents: [], filesUnavailable: true }
        : { project, milestones, documents, filesUnavailable: false };
    }),
  );
  return {
    groups: loaded.filter((group) => group !== null && group !== FAILED),
    incomplete: loaded.includes(FAILED),
  };
}

export default async function MilestonesPage() {
  const session = await getSession();
  if (!session) redirect(LOGIN);
  const [items, display, delivery, me] = await Promise.all([
    listPortalSalesOrders(session),
    getPortalDisplay(session),
    deliveryGroups(session),
    attempt(getMe(session), null).then((value) => (value === FAILED ? null : value)),
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) redirect(LOGIN);
    if (error instanceof ApiError && error.status === 403) redirect('/no-access');
    throw error;
  });

  return (
    <main className={styles.main}>
      <header className={styles.head}>
        <h1 className={styles.title}>Your milestones</h1>
      </header>
      {delivery.incomplete && (
        <Alert tone="warning" role="status">
          Some project milestones could not be loaded. Refresh the page to try again.
        </Alert>
      )}
      {delivery.groups.length > 0 && (
        <DeliveryMilestones
          groups={delivery.groups}
          display={display}
          canSignOff={
            me?.permissions?.some((grant) => grant.permission === 'portal.uat.sign_off') ??
            session.roles.includes('customer_admin')
          }
          canUpload={
            me?.permissions?.some((grant) => grant.permission === 'portal.document.upload') ?? true
          }
        />
      )}
      <section className={deliveryStyles.section}>
        <h2>Payment schedule milestones</h2>
        <p className={styles.lede}>
          Each confirmed order is billed in milestones. Open an order to see them.
        </p>
        {items.length === 0 ? (
          <EmptyState title="No orders yet" icon="list-checks">
            When you accept a quotation and we confirm the order, its milestones appear here.
          </EmptyState>
        ) : (
          <OrderList items={items} display={display} />
        )}
      </section>
    </main>
  );
}
