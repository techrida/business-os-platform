import { DEFAULT_ROWS, pageWindow, ROWS_OPTIONS } from '@bos/contracts';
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
import { listConnectionCalls, listConnections } from '@/lib/api-integrations';
import { getPermissionCheck } from '@/lib/live-permissions';
import { readList, type RawParams } from '@/lib/list-params';

import { ListPager } from '../../../../invoices/_components/list-pager';
import { BackToSettings } from '../../../_components/back-link';
import admin from '../../../admin.module.css';
import { formatInstant } from '../../../format';
import { requireSection } from '../../../guard';
import { section } from '../../../section';
import { SectionError } from '../../../ui';
import area from '../../integrations.module.css';
import { RetryCallButton } from '../connection-forms';
import { CALL_DIRECTION, CALL_STATUS, CONNECTION_STATUS } from '../labels';
import { CALL_RETRY_TIMING } from '../copy';

export const metadata: Metadata = { title: 'Connection calls · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/connections';
const LIST = {
  search: false,
  single: { status: ['dead'] },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

/** Settings > Integrations > Connections > one connection: the log of every call, newest first. */
export default async function ConnectionCallsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawParams>;
}) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) notFound();

  const here = `${PATH}/${id}`;
  const session = await requireSection('connections', here);
  const canWrite = (await getPermissionCheck(session))('integrations.connections.write');

  const raw = await searchParams;
  const list = readList(raw, LIST);
  const status = list.single.status === 'dead' ? 'dead' : undefined;

  const conns = await section('view connections', () => listConnections(session));
  if (!conns.ok) {
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <Breadcrumb items={[{ label: 'Connections', href: PATH }, { label: 'Connection' }]} />
        <Alert
          tone="error"
          role="alert"
          actions={
            <LinkButton href={here} variant="secondary" size="small">
              Try again
            </LinkButton>
          }
        >
          {conns.message}
        </Alert>
      </Page>
    );
  }
  const conn = conns.data.find((c) => c.id === id);
  if (!conn) notFound();

  let window = pageWindow(list.page, list.rows);
  const fetchPage = () =>
    listConnectionCalls(session, id, {
      limit: window.limit,
      offset: window.offset,
      status,
    });
  let page = await section('view the call log', fetchPage);
  if (page.ok) {
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(list.page, list.rows, page.data.total);
    if (page.data.items.length === 0 && page.data.total > 0 && clamped.page !== window.page) {
      window = clamped;
      page = await section('view the call log', fetchPage);
    } else {
      window = clamped;
    }
  }
  const state = CONNECTION_STATUS[conn.status];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <Breadcrumb items={[{ label: 'Connections', href: PATH }, { label: conn.name }]} />
      <PageHeader
        title={conn.name}
        status={<Badge tone={state.tone}>{state.label}</Badge>}
        description={`Service: ${conn.adapterKey}`}
      />
      <TabNav
        label="Which calls"
        activeHref={status === 'dead' ? `${here}?status=dead` : here}
        items={[
          { href: here, label: 'All calls' },
          { href: `${here}?status=dead`, label: 'Failed' },
        ]}
      />
      <Panel
        title={status === 'dead' ? 'Failed calls' : 'Call log'}
        description={CALL_RETRY_TIMING}
      >
        {!page.ok ? (
          <SectionError message={page.message} />
        ) : page.data.items.length === 0 ? (
          <EmptyState
            icon="repeat"
            headingLevel={3}
            title={status === 'dead' ? 'No failed calls' : 'No calls yet'}
          >
            {status === 'dead'
              ? null
              : 'A call appears here when Business OS uses this service or the service sends a message.'}
          </EmptyState>
        ) : (
          <>
            <Table caption="Calls, newest first" minWidth={720}>
              <thead>
                <tr>
                  <Th>Direction</Th>
                  <Th>Operation</Th>
                  <Th>Status</Th>
                  <Th align="end">Tries</Th>
                  <Th>When</Th>
                  <Th>
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {page.data.items.map((c) => {
                  const callState = CALL_STATUS[c.status];
                  return (
                    <tr key={c.id}>
                      <Td>{CALL_DIRECTION[c.direction]}</Td>
                      <Th scope="row" className={admin.rowHead}>
                        <CellTitle
                          title={c.operation}
                          meta={c.externalRef === null ? undefined : `Reference ${c.externalRef}`}
                        />
                      </Th>
                      <Td>
                        <CellTitle
                          title={<Badge tone={callState.tone}>{callState.label}</Badge>}
                          note={c.error ?? undefined}
                        />
                      </Td>
                      <Td align="end">{`${c.attempts} of ${c.maxAttempts}`}</Td>
                      <Td nowrap>
                        <CellTitle
                          title={formatInstant(c.finishedAt ?? c.createdAt)}
                          note={
                            c.status === 'queued' && c.nextAttemptAt !== null
                              ? `Next try ${formatInstant(c.nextAttemptAt)}`
                              : undefined
                          }
                        />
                      </Td>
                      <Td align="end">
                        {canWrite && c.status === 'dead' ? (
                          <div className={area.wideOnly}>
                            <RetryCallButton
                              connectionId={id}
                              callId={c.id}
                              label={`${c.operation} from ${formatInstant(c.createdAt)}`}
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
              label="Call log pages"
            />
          </>
        )}
      </Panel>
    </Page>
  );
}
