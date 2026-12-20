import {
  countryName,
  pageWindow,
  PARTY_ROLES,
  type PartyDto,
  type PartyRole,
  type Permission,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { PartyFilters } from '@/components/p2/parties/party-filters';
import styles from '@/components/p2/parties/parties.module.css';
import {
  PARTY_KIND_LABEL,
  partyHasVisibleGaps,
  ROLE_LABEL,
  ROLE_TONE,
  WRITE_PERMISSIONS,
} from '@/components/p2/parties/model';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Pagination } from '@/components/ui/pagination';
import { Table, Td, Th } from '@/components/ui/table';
import { listParties } from '@/lib/api-parties';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { when } from '@/lib/kernel-format';
import {
  activeFilterLabels,
  clearFiltersHref,
  hrefWith,
  readList,
  type RawParams,
} from '@/lib/list-params';

export const metadata: Metadata = { title: 'Parties · Business OS' };
export const dynamic = 'force-dynamic';

const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZES = [10, DEFAULT_PAGE_SIZE, 50, 100];
/** The URL is the state: `role`, `incomplete=true`, `q`, `page` and `rows`. */
const LIST = {
  single: { role: PARTY_ROLES, incomplete: ['true'] },
  rows: { allowed: PAGE_SIZES, default: DEFAULT_PAGE_SIZE },
} as const;
const FILTER_LABELS = {
  role: { label: 'Role', format: (value: string) => ROLE_LABEL[value as PartyRole] ?? value },
  incomplete: { label: 'Details', format: () => 'Incomplete only' },
};

function RoleBadges({ party }: { party: PartyDto }) {
  return (
    <div className={styles.flags}>
      {party.roles.map((role) => (
        <Badge key={role} tone={ROLE_TONE[role]}>
          {ROLE_LABEL[role]}
        </Badge>
      ))}
      {partyHasVisibleGaps(party) ? (
        <Badge tone="warning">
          Incomplete
          <span className="sr-only">: missing an address or a 9-digit PAN/VAT</span>
        </Badge>
      ) : null}
    </div>
  );
}

function Row({ party }: { party: PartyDto }) {
  const details = `/parties/${encodeURIComponent(party.id)}`;
  const location =
    party.addressCity === null
      ? countryName(party.country)
      : `${party.addressCity}, ${countryName(party.country)}`;
  return (
    <tr>
      <Td>
        <Link href={details}>{party.legalName}</Link>
        <div className={styles.contactMeta}>
          <span>{party.code}</span>
          {party.aliases.length > 0 ? (
            <span> · Legacy: {party.aliases.map((alias) => alias.code).join(', ')}</span>
          ) : null}
        </div>
      </Td>
      <Td>
        <RoleBadges party={party} />
      </Td>
      <Td nowrap>{party.panVatNo ?? <span className={styles.contactMeta}>Not set</span>}</Td>
      <Td>{location}</Td>
      <Td>{PARTY_KIND_LABEL[party.kind]}</Td>
      <Td nowrap>
        <time dateTime={party.updatedAt}>{when(party.updatedAt, 'date')}</time>
      </Td>
    </tr>
  );
}

export default async function PartiesPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession('/parties');
  const grants = await getGrants(session);
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  const params = await searchParams;
  const state = readList(params, LIST);
  const { q, page, rows: pageSize } = state;
  const role = state.single.role as PartyRole | undefined;
  const incomplete = state.single.incomplete === 'true';
  const at = (patch: Parameters<typeof hrefWith>[2]) => hrefWith('/parties', params, patch);

  let parties: PartyDto[] | null = null;
  let total: number | null = null;
  let problem: { message: string; status: number } | null = null;
  try {
    const window = pageWindow(page, pageSize);
    const result = await listParties(session, {
      ...(q !== undefined ? { q } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(incomplete ? { incomplete: true } : {}),
      limit: window.limit,
      offset: window.offset,
    });
    parties = result.items;
    total = result.total;
  } catch (err) {
    const f = failureOf(err);
    problem = { message: f.message, status: f.status };
  }

  const hasNext =
    parties !== null && (total !== null ? page * pageSize < total : parties.length === pageSize);
  const first = (page - 1) * pageSize + 1;
  const mayWrite = WRITE_PERMISSIONS.some((permission) => can(permission));
  const actions = mayWrite ? (
    <>
      <LinkButton href="/imports" variant="secondary" size="large">
        Import from spreadsheet
      </LinkButton>
      <LinkButton href="/parties/new" size="large">
        New party
      </LinkButton>
    </>
  ) : (
    <LinkButton href="/imports" variant="secondary" size="large">
      Import from spreadsheet
    </LinkButton>
  );
  const pages = [...(page > 1 ? [page - 1] : []), page, ...(hasNext ? [page + 1] : [])].map(
    (number) => ({ page: number, href: at({ page: number > 1 ? number : null }) }),
  );
  const filtersOn = activeFilterLabels(state, FILTER_LABELS, 'Search');
  const clearHref = clearFiltersHref('/parties', params, LIST);

  return (
    <HubLayout
      entryId="core.parties"
      title="Parties"
      activeHref="/parties"
      can={can}
      actions={actions}
    >
      <HubDescription>
        Every customer, vendor and partner organization, with its roles, codes and shared contacts.
      </HubDescription>

      <PartyFilters
        role={role}
        incomplete={incomplete}
        rows={pageSize !== DEFAULT_PAGE_SIZE ? pageSize : undefined}
      />
      {total !== null && parties !== null ? (
        <ResultCount shown={parties.length} total={total} noun="party" />
      ) : null}

      {problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            problem.status === 403 ? 'Your roles do not include parties' : 'Parties did not load'
          }
          actions={
            problem.status !== 403 ? (
              <Link href={at({ page: page > 1 ? page : null })}>Reload parties</Link>
            ) : null
          }
        >
          {problem.status === 403
            ? 'Parties are for the sales, procurement and partner teams. Ask an administrator if you need access.'
            : problem.message}
        </Alert>
      ) : parties !== null && parties.length === 0 ? (
        filtersOn.length > 0 ? (
          <EmptyState
            title="No parties match."
            icon="search"
            action={
              <LinkButton href={clearHref} variant="secondary">
                Clear filters
              </LinkButton>
            }
          >
            Hidden by {filtersOn.join('; ')}. Check the spelling, or search by the party code,
            PAN/VAT or a legacy number instead.
          </EmptyState>
        ) : page > 1 ? (
          <EmptyState title="There are no more parties.">
            <Link href={at({ page: null })}>Back to the first page</Link>
          </EmptyState>
        ) : (
          <EmptyState title="No parties yet." icon="building" action={actions}>
            Add a party or import a spreadsheet to create organizations and their contacts.
          </EmptyState>
        )
      ) : parties !== null ? (
        <div className={styles.stack}>
          <Table caption="Parties" minWidth={920}>
            <thead>
              <tr>
                <Th>Organization</Th>
                <Th>Roles</Th>
                <Th>PAN/VAT</Th>
                <Th>Location</Th>
                <Th>Legal form</Th>
                <Th>Updated</Th>
              </tr>
            </thead>
            <tbody>
              {parties.map((party) => (
                <Row key={party.id} party={party} />
              ))}
            </tbody>
          </Table>
          <Pagination
            label="Party pages"
            summary={`Showing ${first}–${first + parties.length - 1}${total !== null ? ` of ${total}` : ''}`}
            currentPage={page}
            pages={pages}
            {...(page > 1 ? { previousHref: at({ page: page - 1 > 1 ? page - 1 : null }) } : {})}
            {...(hasNext ? { nextHref: at({ page: page + 1 }) } : {})}
          />
        </div>
      ) : null}
    </HubLayout>
  );
}
