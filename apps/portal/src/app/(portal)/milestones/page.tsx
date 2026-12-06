import type { Permission } from '@bos/contracts';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { Alert } from '@/components/portal/alert';
import styles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { PROJECT_TABS } from '@/components/portal/project-tabs';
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

import { DeliverySection, type Delivery } from './_components/delivery-milestones';
import deliveryStyles from './_components/delivery-milestones.module.css';
import { OrderList } from './_components/order-list';

export const dynamic = 'force-dynamic';
const LOGIN = '/auth/login?returnTo=%2Fmilestones';

const FAILED = Symbol('failed');

/** A delivery read that may fail on its own; 403 means "nothing to show". Never throws. */
async function attempt<T>(load: Promise<T>, forbidden: T): Promise<T | typeof FAILED> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return forbidden;
    return FAILED;
  }
}

/**
 * Streams after the payment schedule. It never rejects: a signed-out session is caught by the
 * awaited reads in the page, so here any failure only marks the section incomplete.
 */
async function deliveryGroups(session: Session): Promise<Delivery> {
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
  const delivery = deliveryGroups(session);
  const [items, display, me] = await Promise.all([
    listPortalSalesOrders(session),
    getPortalDisplay(session),
    getMe(session).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) throw error;
      return null;
    }),
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) redirect(LOGIN);
    if (error instanceof ApiError && error.status === 403) redirect('/no-access');
    throw error;
  });
  // When the lookup fails the page offers no action rather than guess grants from the role.
  const has = (permission: Permission) =>
    !!me?.permissions?.some((grant) => grant.permission === permission);

  return (
    <main className={styles.main}>
      <header className={styles.head}>
        <h1 className={styles.title}>Your milestones</h1>
      </header>
      <PortalTabs label="Projects" tabs={PROJECT_TABS} />
      {me === null && (
        <Alert tone="warning" role="status">
          We could not load your permissions, so this page is read-only. Reload the page to try
          again.
        </Alert>
      )}
      <Suspense
        fallback={
          <p className={styles.lede} role="status">
            Loading project milestones…
          </p>
        }
      >
        <DeliverySection
          delivery={delivery}
          display={display}
          canSignOff={has('portal.uat.sign_off')}
          canUpload={has('portal.document.upload')}
        />
      </Suspense>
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
