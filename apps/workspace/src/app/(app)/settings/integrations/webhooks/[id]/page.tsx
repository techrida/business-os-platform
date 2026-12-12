import { DEFAULT_ROWS, ROWS_OPTIONS, pageWindow } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { TabNav } from '@/components/ui/tab-nav';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listWebhookDeliveries, listWebhooks } from '@/lib/api-webhooks';
import { readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../../../invoices/_components/list-pager';
import { BackToSettings } from '../../../_components/back-link';
import admin from '../../../admin.module.css';
import { formatInstant } from '../../../format';
import { requireSection } from '../../../guard';
import { section } from '../../../section';
import { SectionError } from '../../../ui';
import area from '../../integrations.module.css';
import { RETRY_TIMING } from '../copy';
import { DELIVERY_STATUS, SUBSCRIPTION_STATUS } from '../labels';
import { ReplayButton } from '../webhook-forms';

export const metadata: Metadata = { title: 'Webhook deliveries · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/webhooks';
const LIST = {
  search: false,
  single: { status: ['dead'] },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

/** One webhook's delivery log: newest first, paged, with Replay on a finished delivery for a replay holder. */
export default async function WebhookDeliveriesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawParams>;
}) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) notFound();
  const here = `${PATH}/${id}`;
  const session = await requireSection('webhooks', here);
  const canReplay = (await getPermissionCheck(session))('integrations.webhooks.replay');
  const raw = await searchParams;
  const list = readList(raw, LIST);
  const status = list.single.status === 'dead' ? 'dead' : undefined;

  const subs = await section('view webhooks', () => listWebhooks(session));
  if (!subs.ok) {
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <Breadcrumb items={[{ label: 'Webhooks', href: PATH }, { label: 'Webhook' }]} />
        <Alert
          tone="error"
          role="alert"
          actions={
            <LinkButton href={here} variant="secondary" size="small">
              Try again
            </LinkButton>
          }
        >
          {subs.message}
        </Alert>
      </Page>
    );
  }
  const sub = subs.data.find((w) => w.id === id);
  if (sub === undefined) notFound();

  let window = pageWindow(list.page, list.rows);
  const fetchPage = () =>
    listWebhookDeliveries(session, id, {
      limit: window.limit,
      offset: window.offset,
      status,
    });
  let page = await section('view webhook deliveries', fetchPage);
  if (page.ok) {
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(list.page, list.rows, page.data.total);
    if (page.data.items.length === 0 && page.data.total > 0 && clamped.page !== window.page) {
      window = clamped;
      page = await section('view webhook deliveries', fetchPage);
    } else {
      window = clamped;
    }
  }
  const badge = SUBSCRIPTION_STATUS[sub.status];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <Breadcrumb items={[{ label: 'Webhooks', href: PATH }, { label: sub.name }]} />
      <PageHeader
        title={sub.name}
        status={<Badge tone={badge.tone}>{badge.label}</Badge>}
        description={sub.url}
      />
      <TabNav
        label="Which deliveries"
        activeHref={status === 'dead' ? `${here}?status=dead` : here}
        items={[
          { href: here, label: 'All deliveries' },
          { href: `${here}?status=dead`, label: 'Failed' },
        ]}
      />
      <Panel
        title={status === 'dead' ? 'Failed deliveries' : 'Deliveries'}
        description={RETRY_TIMING}
      >
        {!page.ok ? (
          <SectionError message={page.message} />
        ) : page.data.items.length === 0 ? (
          <EmptyState
            icon="git-branch"
            headingLevel={3}
            title={status === 'dead' ? 'No failed deliveries' : 'No deliveries yet'}
          >
            {status === 'dead'
              ? null
              : 'A delivery appears here when an event this webhook listens to happens.'}
          </EmptyState>
        ) : (
          <>
            <Table caption="Deliveries, newest first" minWidth={720}>
              <thead>
                <tr>
                  <Th>Event</Th>
                  <Th>Status</Th>
                  <Th align="end">Tries</Th>
                  <Th>Answer</Th>
                  <Th>When</Th>
                  <Th>
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {page.data.items.map((d) => {
                  const state = DELIVERY_STATUS[d.status];
                  return (
                    <tr key={d.id}>
                      <Th scope="row" className={admin.rowHead}>
                        <CellTitle
                          title={d.eventType}
                          meta={d.replaySeq > 0 ? `Sent again (${d.replaySeq})` : undefined}
                        />
                      </Th>
                      <Td>
                        <Badge tone={state.tone}>{state.label}</Badge>
                      </Td>
                      <Td align="end">{d.attempts}</Td>
                      <Td>
                        <CellTitle
                          title={d.responseStatus === null ? 'None' : String(d.responseStatus)}
                          note={d.lastError ?? undefined}
                        />
                      </Td>
                      <Td nowrap>
                        <CellTitle
                          title={formatInstant(d.deliveredAt ?? d.createdAt)}
                          note={
                            d.status === 'pending' && d.nextAttemptAt !== null
                              ? `Next try ${formatInstant(d.nextAttemptAt)}`
                              : undefined
                          }
                        />
                      </Td>
                      <Td align="end">
                        {canReplay && (d.status === 'delivered' || d.status === 'dead') ? (
                          <div className={area.wideOnly}>
                            <ReplayButton
                              subscriptionId={id}
                              deliveryId={d.id}
                              label={`${d.eventType} from ${formatInstant(d.createdAt)}`}
                            />
                          </div>
                        ) : null}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <ListPager
              pathname={here}
              current={raw}
              window={window}
              total={page.data.total}
              label="Delivery pages"
            />
          </>
        )}
      </Panel>
    </Page>
  );
}
