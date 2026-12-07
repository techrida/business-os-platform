import { randomUUID } from 'node:crypto';

import {
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  CUSTOMER_LIST_MAX_LIMIT,
  MAX_QUOTATION_ROWS,
  pageWindow,
  type ContractListItem,
  type ContractStatus,
  type ContractType,
} from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';

import { CONTRACT_TYPE_LABELS } from '@/app/(app)/settings/documents/templates/_components/labels';
import { listCustomers } from '@/components/p2/customers/api';
import { listQuotations } from '@/components/p2/quotations/api';
import listStyles from '@/components/p2/quotations/list.module.css';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubLayout } from '@/components/ui/hub-layout';
import { Pagination } from '@/components/ui/pagination';
import { Table, Td, Th } from '@/components/ui/table';
import { listContracts } from '@/lib/api-contracts';
import { failureOf } from '@/lib/api-kernel';
import { listDocumentTemplates } from '@/lib/api-templates';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import {
  activeFilterLabels,
  clearFiltersHref,
  DEFAULT_ROWS,
  hrefWith,
  readList,
  type RawParams,
} from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import styles from './_components/contracts.module.css';
import { NewContractDialog } from './_components/new-contract-dialog';
import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TONES,
  VERSION_STATUS_LABELS,
  VERSION_STATUS_TONES,
} from './_lib/model';
import { ContractsFilters } from './contracts-filters';

export const metadata: Metadata = { title: 'Contracts · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/contracts';
const FILTERS = { single: { type: CONTRACT_TYPES, status: CONTRACT_STATUSES } };
const DASH = '—';

function ContractRow({
  item,
  numberSystems,
}: {
  item: ContractListItem;
  numberSystems: NumberSystems;
}) {
  return (
    <tr>
      <Td>
        <Link href={`/contracts/${item.id}`} className={listStyles.number}>
          {item.number}
        </Link>
        <span className={styles.secondary}>{item.title}</span>
      </Td>
      <Td>{item.customer.name}</Td>
      <Td>{CONTRACT_TYPE_LABELS[item.contractType]}</Td>
      <Td>
        <span className={styles.badges}>
          <Badge tone={CONTRACT_STATUS_TONES[item.status]}>
            {CONTRACT_STATUS_LABELS[item.status]}
          </Badge>
          {item.versionStatus === 'pending_approval' || item.versionStatus === 'returned' ? (
            <Badge tone={VERSION_STATUS_TONES[item.versionStatus]}>
              {VERSION_STATUS_LABELS[item.versionStatus]}
            </Badge>
          ) : null}
        </span>
      </Td>
      <Td nowrap>
        {item.amount === null || item.currency === null
          ? DASH
          : money(item.amount, item.currency, numberSystems)}
      </Td>
      <Td nowrap>{item.signedAt === null ? DASH : when(item.signedAt, 'date')}</Td>
      <Td nowrap>{item.effectiveTo === null ? DASH : when(item.effectiveTo, 'date')}</Td>
    </tr>
  );
}

export default async function ContractsPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const params = await searchParams;
  const state = readList(params, FILTERS);
  const { q, rows } = state;
  const type = state.single.type as ContractType | undefined;
  const status = state.single.status as ContractStatus | undefined;
  const view = params.view === 'awaiting_signature' ? 'awaiting_signature' : 'all';
  const filtered = q !== undefined || type !== undefined || status !== undefined;
  const pageHref = (page: number) => hrefWith(PATH, params, { page: page > 1 ? page : undefined });
  const here = pageHref(state.page);
  const session = await requireStaffSession(here);
  const [allowed, numberSystems] = await Promise.all([
    getPermissionCheck(session),
    getNumberSystems(),
  ]);
  const canDraft = allowed('contract.draft');
  const readPage = (page: number) =>
    listContracts(session, {
      q,
      type,
      status,
      view,
      limit: rows,
      offset: pageWindow(page, rows).offset,
    });
  const [list, quotations, customers, templates] = await Promise.all([
    readPage(state.page).then(
      (result) => ({ result, problem: null }),
      (err: unknown) => ({ result: null, problem: failureOf(err) }),
    ),
    canDraft
      ? listQuotations(session, { status: 'accepted', limit: MAX_QUOTATION_ROWS }).catch(() => null)
      : null,
    canDraft ? listCustomers(session, { limit: CUSTOMER_LIST_MAX_LIMIT }).catch(() => null) : null,
    canDraft
      ? listDocumentTemplates(session, { documentType: 'contract', status: 'published' }).catch(
          () => null,
        )
      : null,
  ]);
  let result = list.result;
  let current = pageWindow(state.page, rows, result?.total);
  if (result !== null && current.page !== state.page && result.total > 0) {
    result = await readPage(current.page).catch(() => result);
    current = pageWindow(current.page, rows, result?.total);
  }
  const items = result?.items ?? null;
  const total = result?.total ?? 0;
  const activeFilters = activeFilterLabels(
    { q, multi: {}, single: { type, status } },
    {
      type: { label: 'Type', format: (v) => CONTRACT_TYPE_LABELS[v as ContractType] },
      status: { label: 'Status', format: (v) => CONTRACT_STATUS_LABELS[v as ContractStatus] },
    },
  );
  const rowsHref = (size: number) =>
    hrefWith(PATH, params, { rows: size === DEFAULT_ROWS.default ? undefined : size });
  const problem = list.problem;

  return (
    <HubLayout
      entryId="commercial.contracts"
      title="Contracts"
      activeHref={view === 'awaiting_signature' ? '/contracts?view=awaiting_signature' : PATH}
      can={allowed}
      actions={
        canDraft ? (
          <NewContractDialog
            idempotencyKey={randomUUID()}
            quotations={
              quotations?.map((x) => ({
                versionId: x.currentVersionId,
                label: `${x.number} · ${x.customerName}`,
              })) ?? null
            }
            customers={customers?.items.map((x) => ({ id: x.id, label: x.legalName })) ?? null}
            templates={
              templates?.flatMap((x) =>
                x.contractType === null
                  ? []
                  : [
                      {
                        id: x.id,
                        contractType: x.contractType,
                        label: x.name + (x.isDefault ? ' (default)' : ''),
                      },
                    ],
              ) ?? null
            }
          />
        ) : undefined
      }
    >
      <ContractsFilters type={type} status={status} view={view} rows={rows} />
      {items !== null ? <ResultCount shown={items.length} total={total} noun="contract" /> : null}
      {problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            problem.status === 403
              ? 'Your roles do not include contracts.'
              : 'The contracts did not load'
          }
          actions={problem.status === 403 ? null : <Link href={here}>Reload the contracts</Link>}
        >
          {problem.status === 403 ? null : problem.message}
        </Alert>
      ) : items !== null && items.length === 0 ? (
        filtered ? (
          <EmptyState
            title="No contracts match these filters."
            icon="search"
            action={
              <LinkButton href={clearFiltersHref(PATH, params, FILTERS)} variant="secondary">
                Clear filters
              </LinkButton>
            }
          >
            {activeFilters.join(' · ')}
          </EmptyState>
        ) : (
          <EmptyState title="No contracts yet." icon="inbox" />
        )
      ) : items !== null ? (
        <div className={listStyles.results}>
          <Table caption="Contracts" minWidth={760}>
            <thead>
              <tr>
                <Th>Number</Th>
                <Th>Customer</Th>
                <Th>Type</Th>
                <Th>Status</Th>
                <Th>Value</Th>
                <Th>Signed</Th>
                <Th>Ends</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <ContractRow key={item.id} item={item} numberSystems={numberSystems} />
              ))}
            </tbody>
          </Table>
          <div className={listStyles.footer}>
            <Pagination
              summary={`Showing ${current.first}–${current.last} of ${total}`}
              currentPage={current.page}
              pages={Array.from({ length: Math.min(3, current.pageCount) }, (_, i) => {
                const page = Math.max(1, Math.min(current.page - 1, current.pageCount - 2)) + i;
                return { page, href: pageHref(page) };
              })}
              {...(current.page > 1 ? { previousHref: pageHref(current.page - 1) } : {})}
              {...(current.page < current.pageCount
                ? { nextHref: pageHref(current.page + 1) }
                : {})}
            />
            <nav aria-label="Rows per page" className={listStyles.pageSize}>
              <span aria-hidden="true">Rows</span>
              {DEFAULT_ROWS.allowed.map((size) => (
                <LinkButton
                  key={size}
                  href={rowsHref(size)}
                  size="small"
                  variant={size === rows ? 'secondary' : 'tertiary'}
                  aria-current={size === rows ? 'true' : undefined}
                  aria-label={`${size} rows per page`}
                >
                  {size}
                </LinkButton>
              ))}
            </nav>
          </div>
        </div>
      ) : null}
    </HubLayout>
  );
}
