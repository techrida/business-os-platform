import Link from 'next/link';
import {
  HandoverStatusSchema,
  handoverNeedsEscalation,
  missingHandoverItems,
  HANDOVER_CHECKLIST_ITEMS,
} from '@bos/contracts';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { listHandovers } from '@/lib/api-projects';
import { getSalesOrder } from '@/lib/api-billing';
import { Page, PageHeader } from '@/components/ui/page';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Th, Td } from '@/components/ui/table';
import { LinkButton } from '@/components/ui/button';
import { handoverPeople } from './people';
import { NewHandover, StatusFilter } from './queue-controls';
import { statusMeta } from './shared';
import styles from './handover.module.css';

export default async function HandoversPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/handovers');
  const params = await searchParams;
  const status = HandoverStatusSchema.safeParse(params.status).data;
  const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit) || 25)));
  const requestedOffset = Number(params.offset);
  const offset = Number.isSafeInteger(requestedOffset) ? Math.max(0, requestedOffset) : 0;
  const grants = await getGrants(session);
  const result = await listHandovers(session, {
    ...(status ? { status } : {}),
    limit,
    offset,
  }).catch(() => null);
  const people = await handoverPeople(session).catch(() => []);
  const orders = await Promise.all(
    (result?.items ?? []).map(
      async (item) =>
        [
          item.salesOrderId,
          await getSalesOrder(session, item.salesOrderId).catch(() => null),
        ] as const,
    ),
  );
  const orderMap = new Map(orders);
  const href = (next: number) =>
    '/handovers?' +
    new URLSearchParams({
      limit: String(limit),
      offset: String(next),
      ...(status ? { status } : {}),
    }).toString();
  return (
    <Page>
      <PageHeader
        title="Sales handovers"
        description="Prepare sales orders for delivery and review handovers."
        actions={hasGrant(grants, 'project.handover.write') ? <NewHandover /> : null}
      />
      <StatusFilter status={status ?? ''} limit={limit} />
      {!result ? (
        <Alert
          tone="error"
          title="Handovers could not load"
          actions={<Link href="/handovers">Try again</Link>}
        />
      ) : (
        <>
          {result.items.length === 0 ? (
            <EmptyState
              icon="file-text"
              title={
                offset > 0 && result.total > 0
                  ? 'No handovers on this page'
                  : status
                    ? 'No matching handovers'
                    : 'No handovers yet'
              }
              action={
                status ? (
                  <LinkButton variant="secondary" href="/handovers">
                    Clear filter
                  </LinkButton>
                ) : null
              }
            >
              {status
                ? 'Choose another status to see more handovers.'
                : 'Create a handover from a confirmed sales order.'}
            </EmptyState>
          ) : (
            <Table caption="Sales handovers" minWidth={900}>
              <thead>
                <tr>
                  <Th>Sales order</Th>
                  <Th>Status</Th>
                  <Th>Proposed PM</Th>
                  <Th>Checklist</Th>
                  <Th>Returns</Th>
                  <Th>Submitted / decided</Th>
                  <Th>Action</Th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((item) => {
                  const meta = statusMeta[item.status];
                  const date = item.decidedAt ?? item.submittedAt;
                  return (
                    <tr key={item.id}>
                      <Td>
                        <Link href={'/handovers/' + item.id}>
                          {orderMap.get(item.salesOrderId)?.order.number ?? item.salesOrderId}
                        </Link>
                      </Td>
                      <Td>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </Td>
                      <Td>
                        {people.find((p) => p.id === item.proposedProjectManagerUserId)?.name ??
                          (item.proposedProjectManagerUserId ? 'Name unavailable' : 'Unassigned')}
                      </Td>
                      <Td>
                        {HANDOVER_CHECKLIST_ITEMS.length -
                          missingHandoverItems(item.checklist).length}{' '}
                        / 8 complete
                      </Td>
                      <Td>
                        {handoverNeedsEscalation(item.returnCount) ? (
                          <Badge tone="warning">{item.returnCount} · Escalated</Badge>
                        ) : (
                          item.returnCount
                        )}
                      </Td>
                      <Td>
                        {date ? (
                          <time dateTime={date}>{new Date(date).toLocaleDateString('en-GB')}</time>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td>
                        <div className={styles.actions}>
                          <Link href={'/handovers/' + item.id}>View</Link>
                          {item.status === 'accepted' && item.projectId && (
                            <Link href={'/projects/' + item.projectId}>Project</Link>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          <nav aria-label="Pagination" className={styles.actions}>
            <span>
              {result.total ? Math.min(offset + 1, result.total) : 0}–
              {Math.min(offset + result.items.length, result.total)} of {result.total}
            </span>
            {offset > 0 && (
              <LinkButton variant="secondary" href={href(Math.max(0, offset - limit))}>
                Previous
              </LinkButton>
            )}
            {offset + limit < result.total && (
              <LinkButton variant="secondary" href={href(offset + limit)}>
                Next
              </LinkButton>
            )}
          </nav>
        </>
      )}
    </Page>
  );
}
