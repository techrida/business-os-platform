import type { Metadata } from 'next';

import { listCustomers } from '@/components/p2/customers/api';
import { Page, PageHeader } from '@/components/ui/page';
import { getClientCatalog } from '@/lib/api-client-catalog';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';

import { ClientAccessItemsForm } from './client-access-items-form';

export const metadata: Metadata = { title: 'Client access items · Business OS' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTOMER_OPTIONS = 100;

export default async function ClientAccessItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ customerId?: string | string[] }>;
}) {
  const session = await requireSection('client-access-items');
  const params = await searchParams;
  const raw = Array.isArray(params.customerId) ? params.customerId[0] : params.customerId;
  const customerId = raw !== undefined && UUID.test(raw) ? raw : null;
  const [catalog, customers] = await Promise.all([
    section('load client access items', () => getClientCatalog(session, customerId ?? undefined)),
    section('load customers', () => listCustomers(session, { limit: CUSTOMER_OPTIONS })),
  ]);

  const loaded = customers.ok
    ? customers.data.items.map((customer) => ({
        value: customer.id,
        label: customer.legalName,
      }))
    : [];
  const customerOptions =
    customerId === null || loaded.some((option) => option.value === customerId)
      ? loaded
      : [...loaded, { value: customerId, label: 'Selected customer' }];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Client access items"
        description="Choose which catalogue items each client can see and request in the customer portal. The organisation default applies to every client that has no custom list."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {catalog.ok ? (
          <ClientAccessItemsForm
            key={customerId ?? 'org'}
            customerId={customerId}
            customerOptions={customerOptions}
            snapshot={catalog.data}
          />
        ) : (
          <SectionError message={catalog.message} />
        )}
      </div>
    </Page>
  );
}
