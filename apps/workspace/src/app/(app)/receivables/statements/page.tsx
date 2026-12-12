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

function Problem({ title, message }: { title: string; message: string }) {
  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Receivables', href: '/receivables/aging' }, { label: 'Statements' }]}
      />
      <Alert tone="info" role="alert" title={title}>
        {message}
      </Alert>
    </Page>
  );
}

/** Receivables > Statements (P7 C26): pick a customer and a period, then download the statement PDF. */
export default async function ReceivablesStatementsPage({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const session = await requireStaffSession(HERE);

  // A person without ar.read is told so without the page fetching anything for them.
  const can = await getPermissionCheck(session);
  if (!can('ar.read')) {
    return (
      <Problem
        title="Your roles do not include receivables"
        message="Receivables are for the accounts and finance team. Ask an administrator if you need access."
      />
    );
  }

  const raw = (await searchParams).customer;
  const customer = typeof raw === 'string' && isGuid(raw) ? raw : '';
  const listed = await listCustomers(session, { limit: 100 })
    .then((result) => result.items.map((row) => ({ value: row.id, label: row.legalName })))
    .catch(() => null);
  const customerOptions =
    listed !== null && customer !== '' && !listed.some((option) => option.value === customer)
      ? [...listed, { value: customer, label: 'Selected customer' }]
      : listed;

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
