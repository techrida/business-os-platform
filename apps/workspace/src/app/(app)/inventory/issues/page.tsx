import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  STOCK_ISSUE_PURPOSES,
  STOCK_ISSUE_STATUSES,
  pageWindow,
  type StockIssueListItem,
  type StockIssuePurpose,
  type StockIssueStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Table, Td, Th } from '@/components/ui/table';
import { listStockIssues } from '@/lib/api-stock-issues';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { IssuesFilters } from './issues-filters';
import { issueFailure } from './_lib/failure';
import { ISSUE_PURPOSE_LABEL, ISSUES_PATH, NO_STOCK_ACCESS } from './_lib/model';

export const metadata: Metadata = { title: 'Issues · Business OS' };
export const dynamic = 'force-dynamic';

const LIST = {
  multi: { status: STOCK_ISSUE_STATUSES, purpose: STOCK_ISSUE_PURPOSES },
  single: {},
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function IssuesPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(ISSUES_PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="supply.stock-tasks"
      title="Issues"
      activeHref={ISSUES_PATH}
      can={can}
      actions={
        hasGrant(grants, 'inventory.stock.move') ? (
          <LinkButton href={ISSUES_PATH + '/new'}>New issue</LinkButton>
        ) : undefined
      }
    >
      {children}
    </HubLayout>
  );

  if (!hasGrant(grants, 'inventory.stock.read')) {
    return hub(
      <Alert
        tone="info"
        role="status"
        title={NO_STOCK_ACCESS}
        actions={
          <LinkButton href="/" variant="secondary">
            Back to the start page
          </LinkButton>
        }
      >
        Ask an administrator if you need to see stock.
      </Alert>,
    );
  }

  const params = await searchParams;
  const list = readList(params, LIST);
  let window = pageWindow(list.page, list.rows);
  let rows: StockIssueListItem[] = [];
  let total = 0;
  let problem: string | null = null;
  try {
    const fetchPage = () =>
      listStockIssues(session, {
        ...(list.q !== undefined ? { q: list.q } : {}),
        status: list.multi.status as StockIssueStatus[],
        purpose: list.multi.purpose as StockIssuePurpose[],
        limit: window.limit,
        offset: window.offset,
      });
    let result = await fetchPage();
    window = pageWindow(list.page, list.rows, result.total);
    if (result.items.length === 0 && result.total > 0) {
      result = await fetchPage();
      window = pageWindow(list.page, list.rows, result.total);
    }
    rows = result.items;
    total = result.total;
  } catch (error) {
    problem = issueFailure(error, 'load').message;
  }
  const filtersOn =
    list.q !== undefined || list.multi.status.length > 0 || list.multi.purpose.length > 0;

  return hub(
    <>
      <HubDescription>
        Stock taken off the shelf for a project, for the company&apos;s own use or as a fixed asset.
      </HubDescription>
      <IssuesFilters status={list.multi.status} purpose={list.multi.purpose} rows={list.rows} />
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {problem === null ? <ResultCount shown={rows.length} total={total} noun="issue" /> : null}
      {problem === null && rows.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No issues match"
            action={<Link href={clearFiltersHref(ISSUES_PATH, params, LIST)}>Clear filters</Link>}
          />
        ) : (
          <EmptyState title="No issues yet">
            Issue stock to a project or for internal use.
          </EmptyState>
        )
      ) : null}
      {problem === null && rows.length > 0 ? (
        <Table caption="Issues" minWidth={800}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Purpose</Th>
              <Th>Project</Th>
              <Th>Department</Th>
              <Th>Status</Th>
              <Th>Posted</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={ISSUES_PATH + '/' + row.id}>{row.number ?? 'Draft'}</Link>
                  {row.isReversal ? <Badge tone="neutral">Undo</Badge> : null}
                </Th>
                <Td>{ISSUE_PURPOSE_LABEL[row.purpose]}</Td>
                <Td>{row.projectName ?? null}</Td>
                <Td>{row.departmentName}</Td>
                <Td>
                  <StockStatusBadge kind="issue" status={row.status} />
                </Td>
                <Td>{row.occurredOn ? when(row.occurredOn, 'date') : null}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {problem === null && total > list.rows ? (
        <ListPager
          pathname={ISSUES_PATH}
          current={params}
          window={window}
          total={total}
          label="Issue pages"
        />
      ) : null}
    </>,
  );
}
