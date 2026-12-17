import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { listCustomers } from '@/components/p2/customers/api';
import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Breadcrumb, Page } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { StatementForm } from './_components/statement-form';
export const metadata: Metadata = { title: 'Statements · Business OS' };
export const dynamic = 'force-dynamic';
const HERE = '/receivables/statements';
export default async function ReceivablesStatementsPage({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession(HERE);
  const can = await getPermissionCheck(session);
  if (!can('ar.read'))
    return (
      <Page>
        <Breadcrumb
          items={[{ label: 'Receivables', href: '/receivables/aging' }, { label: 'Statements' }]}
        />
        <Alert tone="info" role="alert" title="Your roles do not include receivables">
          Receivables are for the accounts and finance team. Ask an administrator if you need
          access.
        </Alert>
      </Page>
    );
  const raw = (await searchParams).customer;
  const customer = typeof raw === 'string' && isGuid(raw) ? raw : '';
  const customerOptions = await listCustomers(session, { limit: 100 })
    .then((r) => r.items.map((c) => ({ value: c.id, label: c.legalName })))
    .catch(() => null);
  if (
    customerOptions !== null &&
    customer !== '' &&
    !customerOptions.some((c) => c.value === customer)
  )
    customerOptions.push({ value: customer, label: 'Selected customer' });
  return (
    <HubLayout entryId="core.receivables" title="Statements" activeHref={HERE} can={can}>
      <HubDescription>
        Download a customer&apos;s statement of account for a period, as a PDF.
      </HubDescription>
      <StatementForm
        customerOptions={customerOptions}
        customer={customer}
        today={kathmanduDateString(new Date())}
      />
    </HubLayout>
  );
}
