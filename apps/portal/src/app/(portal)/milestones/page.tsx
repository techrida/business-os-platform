import { redirect } from 'next/navigation';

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

async function optional<T>(load: Promise<T>, fallback: T): Promise<T> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
    return fallback;
  }
}

async function deliveryGroups(session: Session) {
  const projects = await optional(listPortalProjects(session), []);
  const groups = await Promise.all(
    projects.map(async (project) => {
      const [milestones, documents] = await Promise.all([
        optional(listPortalProjectMilestones(session, project.id), []),
        optional(listPortalProjectDocuments(session, project.id), null),
      ]);
      return documents && milestones.length > 0 ? { project, milestones, documents } : null;
    }),
  );
  return groups.filter((group) => group !== null);
}

export default async function MilestonesPage() {
  const session = await getSession();
  if (!session) redirect(LOGIN);
  const [items, display, groups, me] = await Promise.all([
    listPortalSalesOrders(session),
    getPortalDisplay(session),
    deliveryGroups(session),
    optional(getMe(session), null),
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
      {groups.length > 0 && (
        <DeliveryMilestones
          groups={groups}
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
