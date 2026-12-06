import { randomUUID } from 'node:crypto';

import { LEAD_SOURCES } from '@bos/contracts';
import type { Metadata } from 'next';

import { listLeadCreateOwners } from '@/components/p2/crm/crm-api';
import { sentence } from '@/components/p2/crm/format';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getMe } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { loadEnabledCurrencies } from '@/lib/enabled-currencies.server';
import { getGrants, hasGrant } from '@/lib/grants';

import { createLeadAction } from '../actions';
import { NewLeadForm } from './new-lead-form';

export const metadata: Metadata = { title: 'Create Lead · Business OS' };

export default async function NewLeadPage() {
  const session = await requireStaffSession('/leads/new');
  const mayCreate = hasGrant(await getGrants(session), 'crm.lead.write');
  if (!mayCreate) {
    return (
      <Page>
        <Breadcrumb items={[{ label: 'Leads', href: '/leads' }, { label: 'Create Lead' }]} />
        <PageHeader title="Create Lead" />
        <Alert
          tone="info"
          role="status"
          title="Your roles do not include adding leads"
          actions={
            <LinkButton href="/leads" variant="secondary">
              Back to leads
            </LinkButton>
          }
        >
          Ask an administrator if you need to.
        </Alert>
      </Page>
    );
  }
  const sources = LEAD_SOURCES.map((s) => ({ value: s, label: sentence(s) }));
  // Either failing leaves the form usable: no owner list means the API makes the lead the caller's.
  // The currency read never throws: a failed read gives the default list.
  const enabledRead = loadEnabledCurrencies(session);
  const [ownerList, me] = await Promise.allSettled([listLeadCreateOwners(session), getMe(session)]);
  const enabledCurrencies = await enabledRead;
  const listed = ownerList.status === 'fulfilled' ? ownerList.value : { options: [] };
  const owners = listed.options.map((o) => ({
    value: o.userId,
    label: o.displayName || o.email,
    role: o.role ?? null,
  }));
  const meId = me.status === 'fulfilled' ? me.value.userId : undefined;
  // The owner box starts on a real person: the caller when the lead may be theirs, else the one the API names as
  // where an ownerless lead goes (Default lead owner from Settings, or the Sales head). Never a placeholder.
  const callerId = owners.some((o) => o.value === meId) ? meId : undefined;
  const fallback = callerId === undefined ? listed.fallback : undefined;
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Leads', href: '/leads' }, { label: 'Create Lead' }]} />
      {/* BOS-UI-002: Company and Contact person search what the user may read and always offer Create. */}
      <NewLeadForm
        action={createLeadAction}
        sources={sources}
        owners={owners}
        enabledCurrencies={enabledCurrencies}
        defaultOwnerId={callerId}
        fallbackOwner={
          fallback && {
            id: fallback.userId,
            name: fallback.displayName,
            role: fallback.role ?? null,
            source: fallback.source,
          }
        }
        callerUnplaced={
          meId !== undefined &&
          callerId === undefined &&
          (owners.length > 0 || fallback !== undefined)
        }
        idempotencyKey={randomUUID()}
      />
    </Page>
  );
}
