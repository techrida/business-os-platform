import { randomUUID } from 'node:crypto';

import { LEAD_SOURCES, type CountryCode } from '@bos/contracts';
import type { Metadata } from 'next';

import { getCustomer } from '@/components/p2/customers/api';
import { listLeadCreateOwners } from '@/components/p2/crm/crm-api';
import { sentence } from '@/components/p2/crm/format';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getMe } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { loadEnabledCurrencies } from '@/lib/enabled-currencies.server';
import { getGrants, hasGrant } from '@/lib/grants';
import type { Session } from '@/lib/session';

import { createLeadAction } from '../actions';
import { NewLeadForm } from './new-lead-form';

export const metadata: Metadata = { title: 'Create Lead · Business OS' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface NewLeadQuery {
  customerId?: string | string[] | undefined;
  companyName?: string | string[] | undefined;
}

/** The starting company: a readable customer link, or free text without a link. */
interface InitialCompany {
  name: string;
  customer?: { id: string; country: CountryCode | null } | undefined;
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/**
 * A New Lead link carries only a customer id or a company name. A customer is resolved through the caller's own
 * authorized read: a missing, unreadable or merged one leaves the form blank, without saying why. A free-text name
 * never invents a link, and any other query field (a previous lead's title or contact) is ignored.
 */
async function initialCompanyFor(
  session: Session,
  query: NewLeadQuery,
): Promise<InitialCompany | undefined> {
  const rawCustomer = first(query.customerId)?.trim();
  if (rawCustomer !== undefined && rawCustomer !== '') {
    if (!UUID.test(rawCustomer)) return undefined;
    try {
      const customer = await getCustomer(session, rawCustomer);
      if (customer.mergedIntoId !== null) return undefined;
      return {
        name: customer.legalName,
        customer: { id: customer.id, country: customer.country },
      };
    } catch {
      return undefined;
    }
  }
  const rawCompany = first(query.companyName)?.trim();
  if (rawCompany === undefined || rawCompany === '') return undefined;
  return { name: rawCompany.slice(0, 200) };
}

function returnPathFor(query: NewLeadQuery): string {
  const params = new URLSearchParams();
  const rawCustomer = first(query.customerId)?.trim();
  if (rawCustomer !== undefined && UUID.test(rawCustomer)) {
    params.set('customerId', rawCustomer);
  } else {
    const rawCompany = first(query.companyName)?.trim();
    if (rawCompany !== undefined && rawCompany !== '') {
      params.set('companyName', rawCompany.slice(0, 200));
    }
  }
  const qs = params.toString();
  return qs === '' ? '/leads/new' : `/leads/new?${qs}`;
}

export default async function NewLeadPage({
  searchParams,
}: {
  searchParams?: Promise<NewLeadQuery>;
} = {}) {
  const query = searchParams === undefined ? {} : await searchParams;
  const session = await requireStaffSession(returnPathFor(query));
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
  const [ownerList, me, companyRead] = await Promise.allSettled([
    listLeadCreateOwners(session),
    getMe(session),
    initialCompanyFor(session, query),
  ]);
  const enabledCurrencies = await enabledRead;
  const initialCompany = companyRead.status === 'fulfilled' ? companyRead.value : undefined;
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
        initialCompany={initialCompany}
        idempotencyKey={randomUUID()}
      />
    </Page>
  );
}
