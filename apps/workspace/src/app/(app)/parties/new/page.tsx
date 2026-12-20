import type { Metadata } from 'next';

import { createPartyAction } from '@/components/p2/parties/actions';
import { EMPTY_PARTY_VALUES } from '@/components/p2/parties/forms';
import { WRITE_PERMISSIONS } from '@/components/p2/parties/model';
import { PartyNewForm } from '@/components/p2/parties/party-new-form';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { loadEnabledCurrencies } from '@/lib/enabled-currencies.server';
import { getGrants, hasGrant } from '@/lib/grants';

export const metadata: Metadata = { title: 'New party · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewPartyPage() {
  const session = await requireStaffSession('/parties/new');
  const grants = await getGrants(session);
  const mayWrite = WRITE_PERMISSIONS.some((permission) => hasGrant(grants, permission));
  const enabledCurrencies = mayWrite ? await loadEnabledCurrencies(session) : [];

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Parties', href: '/parties' }, { label: 'New party' }]} />
      {mayWrite ? (
        <>
          <PageHeader
            title="New party"
            description="Add an organization and its first contact. Legal name and the contact's full name are required."
          />
          <PartyNewForm
            action={createPartyAction}
            initial={EMPTY_PARTY_VALUES}
            enabledCurrencies={enabledCurrencies}
            cancelHref="/parties"
            reloadHref="/parties/new"
          />
        </>
      ) : (
        <>
          <PageHeader title="New party" />
          <Alert tone="info" role="status" title="Your roles do not include adding parties">
            You can still view parties. Ask an administrator if you need customer, vendor or partner
            write access.
          </Alert>
        </>
      )}
    </Page>
  );
}
