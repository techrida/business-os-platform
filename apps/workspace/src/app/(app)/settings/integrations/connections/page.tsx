import type { IntegrationConnectionDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { listAdapters, listConnections } from '@/lib/api-integrations';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { formatInstant } from '../../format';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import area from '../integrations.module.css';
import {
  AddConnectionButton,
  DisableConnectionButton,
  TestConnectionButton,
} from './connection-forms';
import { CONNECTION_STATUS } from './labels';

export const metadata: Metadata = { title: 'Connections · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/connections';

function factsOf(c: IntegrationConnectionDto): Fact[] {
  const state = CONNECTION_STATUS[c.status];
  return [
    { key: 'state', label: 'State', value: <Badge tone={state.tone}>{state.label}</Badge> },
    {
      key: 'ok',
      label: 'Last success',
      value: c.lastOkAt === null ? 'Never' : formatInstant(c.lastOkAt),
    },
    {
      key: 'error',
      label: 'Last error',
      value: c.lastError ?? 'None',
      wide: c.lastError !== null,
    },
    { key: 'failures', label: 'Failed in a row', value: String(c.consecutiveFailures) },
    { key: 'credentials', label: 'Credentials', value: c.hasCredentials ? 'Stored' : 'None' },
  ];
}

/** Settings > Integrations > Connections: one card per connection for a reader; write controls for `.write`. */
export default async function ConnectionsPage() {
  const session = await requireSection('connections');
  const canWrite = (await getPermissionCheck(session))('integrations.connections.write');
  const [list, adapters] = await Promise.all([
    section('view connections', () => listConnections(session)),
    canWrite ? section('view connections', () => listAdapters(session)) : null,
  ]);
  const adapterList = adapters?.ok ? adapters.data : [];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Connections"
        description="Links from Business OS to outside services. Each card shows whether the link works; open it for the log of every call."
        actions={
          canWrite ? (
            <div className={area.wideOnly}>
              <AddConnectionButton adapters={adapterList} />
            </div>
          ) : null
        }
      />
      <div className={styles.column}>
        {adapters !== null && !adapters.ok ? (
          <Alert tone="warning">{adapters.message}</Alert>
        ) : null}
        {!list.ok ? (
          <SectionError message={list.message} />
        ) : list.data.length === 0 ? (
          <EmptyState icon="repeat" title="No connections yet">
            Business OS uses no outside service until a connection is added.
          </EmptyState>
        ) : (
          list.data.map((c) => (
            <Panel
              key={c.id}
              headingLevel={2}
              title={<Link href={`${PATH}/${c.id}`}>{c.name}</Link>}
              description={`Service: ${c.adapterKey}`}
              actions={
                canWrite ? (
                  <div className={area.wideOnly}>
                    <div className={area.rowActions}>
                      {c.status !== 'disabled' ? (
                        <TestConnectionButton id={c.id} name={c.name} />
                      ) : null}
                      {c.status !== 'disabled' ? (
                        <DisableConnectionButton id={c.id} name={c.name} version={c.version} />
                      ) : null}
                    </div>
                  </div>
                ) : null
              }
            >
              <FactList facts={factsOf(c)} />
            </Panel>
          ))
        )}
      </div>
    </Page>
  );
}
