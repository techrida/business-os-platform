import { pageWindow, type LeadDto, type OpportunityDto, type PageWindow } from '@bos/contracts';
import Link from 'next/link';

import { listLeadsPage } from '@/components/p2/crm/leads-api';
import { listOpportunitiesPage } from '@/components/p2/crm/opportunities-api';
import { StageBadge } from '@/components/p2/crm/server-bits';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import { Panel } from '@/components/ui/panel';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { failureOf } from '@/lib/api-kernel';
import { hrefWith, type RawParams } from '@/lib/list-params';
import type { Session } from '@/lib/session';

import styles from './customer.module.css';

/** How many related rows the customer page shows per list page. */
export const RELATED_PAGE_SIZE = 5;
const PAGE_LINKS = 5;

export interface RelatedView<T> {
  items: T[];
  total: number;
  pageInfo: PageWindow;
}

/** A `leadsPage` or `opportunitiesPage` query value, clamped to a positive integer page. */
export function parseRelatedPage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || !/^\d{1,6}$/.test(value)) return 1;
  return Math.max(1, Number(value));
}

async function loadRelated<T>(
  requestedPage: number,
  fetchPage: (limit: number, offset: number) => Promise<{ items: T[]; total: number }>,
): Promise<RelatedView<T>> {
  const page = Math.max(1, Math.floor(requestedPage) || 1);
  let pageInfo = pageWindow(page, RELATED_PAGE_SIZE);
  // A concurrent removal can move the last page again during the fallback read.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { items, total } = await fetchPage(pageInfo.limit, pageInfo.offset);
    const current = pageWindow(pageInfo.page, RELATED_PAGE_SIZE, total);
    if (total === 0 || (current.offset === pageInfo.offset && items.length > 0)) {
      return { items, total, pageInfo: current };
    }
    pageInfo = current;
  }
  throw new Error('The list changed while loading. Try again.');
}

/** One page of leads linked to this customer, under the caller's own lead read scope. */
export function loadCustomerLeads(
  session: Session,
  customerId: string,
  requestedPage: number,
): Promise<RelatedView<LeadDto>> {
  return loadRelated(requestedPage, (limit, offset) =>
    listLeadsPage(session, { customerId, limit, offset }),
  );
}

/** One page of opportunities linked to this customer, under the caller's own opportunity read scope. */
export function loadCustomerOpportunities(
  session: Session,
  customerId: string,
  requestedPage: number,
): Promise<RelatedView<OpportunityDto>> {
  return loadRelated(requestedPage, (limit, offset) =>
    listOpportunitiesPage(session, { customerId, limit, offset }),
  );
}

function pageLinks(current: number, count: number): number[] {
  const start = Math.max(1, Math.min(current - 2, count - PAGE_LINKS + 1));
  const end = Math.min(count, start + PAGE_LINKS - 1);
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function RelatedProblem({
  what,
  reason,
  retry,
  forbiddenText,
}: {
  what: string;
  reason: unknown;
  retry: string;
  forbiddenText: string;
}) {
  const failure = failureOf(reason);
  return failure.status === 403 ? (
    <Alert tone="info" role="status" title={`Your roles do not include ${what}`}>
      {forbiddenText}
    </Alert>
  ) : (
    <Alert
      tone="error"
      role="alert"
      title={`The ${what} did not load`}
      actions={<Link href={retry}>Try again</Link>}
    >
      {failure.message}
    </Alert>
  );
}

function RelatedPagination({
  label,
  noun,
  plural,
  total,
  pageInfo,
  href,
}: {
  label: string;
  noun: string;
  plural: string;
  total: number;
  pageInfo: PageWindow;
  href: (page: number) => string;
}) {
  return (
    <Pagination
      label={label}
      summary={`Showing ${pageInfo.first}–${pageInfo.last} of ${total} ${total === 1 ? noun : plural}`}
      currentPage={pageInfo.page}
      pages={pageLinks(pageInfo.page, pageInfo.pageCount).map((page) => ({
        page,
        href: href(page),
      }))}
      {...(pageInfo.page > 1 ? { previousHref: href(pageInfo.page - 1) } : {})}
      {...(pageInfo.page < pageInfo.pageCount ? { nextHref: href(pageInfo.page + 1) } : {})}
    />
  );
}

export function RelatedLeadsPanel({
  result,
  here,
  params,
}: {
  result: PromiseSettledResult<RelatedView<LeadDto>>;
  here: string;
  params: RawParams;
}) {
  return (
    <Panel title="Leads" description="Enquiries linked to this customer.">
      {result.status === 'rejected' ? (
        <RelatedProblem
          what="leads"
          reason={result.reason as unknown}
          retry={hrefWith(here, params, {})}
          forbiddenText="Ask an administrator if you need access to leads."
        />
      ) : result.value.total === 0 ? (
        <EmptyState title="No leads for this customer" icon="target" headingLevel={3}>
          Leads linked to this customer appear here.
        </EmptyState>
      ) : (
        <>
          <Table caption="Related leads" minWidth={420}>
            <thead>
              <tr>
                <Th>Lead</Th>
                <Th>Stage</Th>
              </tr>
            </thead>
            <tbody>
              {result.value.items.map((lead) => (
                <tr className={styles.relatedRow} key={lead.id}>
                  <Td>
                    <CellTitle
                      title={
                        <Link className={styles.relatedLink} href={`/leads/${lead.id}`}>
                          {lead.title}
                        </Link>
                      }
                      meta={lead.number}
                    />
                  </Td>
                  <Td nowrap>
                    <StageBadge kind="lead" stage={lead.stage} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <RelatedPagination
            label="Lead pages"
            noun="lead"
            plural="leads"
            total={result.value.total}
            pageInfo={result.value.pageInfo}
            href={(page) => hrefWith(here, params, { leadsPage: page > 1 ? page : null })}
          />
        </>
      )}
    </Panel>
  );
}

export function RelatedOpportunitiesPanel({
  result,
  here,
  params,
}: {
  result: PromiseSettledResult<RelatedView<OpportunityDto>>;
  here: string;
  params: RawParams;
}) {
  return (
    <Panel title="Opportunities" description="Deals linked to this customer.">
      {result.status === 'rejected' ? (
        <RelatedProblem
          what="opportunities"
          reason={result.reason as unknown}
          retry={hrefWith(here, params, {})}
          forbiddenText="Ask an administrator if you need access to opportunities."
        />
      ) : result.value.total === 0 ? (
        <EmptyState title="No opportunities for this customer" icon="briefcase" headingLevel={3}>
          Convert a qualified lead and its opportunity appears here.
        </EmptyState>
      ) : (
        <>
          <Table caption="Related opportunities" minWidth={420}>
            <thead>
              <tr>
                <Th>Opportunity</Th>
                <Th>Stage</Th>
              </tr>
            </thead>
            <tbody>
              {result.value.items.map((opportunity) => (
                <tr className={styles.relatedRow} key={opportunity.id}>
                  <Td>
                    <CellTitle
                      title={
                        <Link
                          className={styles.relatedLink}
                          href={`/opportunities/${opportunity.id}`}
                        >
                          {opportunity.name}
                        </Link>
                      }
                      meta={opportunity.number}
                    />
                  </Td>
                  <Td nowrap>
                    <StageBadge kind="opportunity" stage={opportunity.stage} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <RelatedPagination
            label="Opportunity pages"
            noun="opportunity"
            plural="opportunities"
            total={result.value.total}
            pageInfo={result.value.pageInfo}
            href={(page) => hrefWith(here, params, { opportunitiesPage: page > 1 ? page : null })}
          />
        </>
      )}
    </Panel>
  );
}
