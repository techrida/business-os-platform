import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listWebhooks } from '@/lib/api-webhooks';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { formatInstant } from '../../format';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import area from '../integrations.module.css';
import { DELIVERY_STATUS, SUBSCRIPTION_STATUS, eventChoices } from './labels';
import {
  AddWebhookButton,
  DeleteWebhookButton,
  PauseButton,
  ResumeButton,
  SendTestButton,
} from './webhook-forms';

export const metadata: Metadata = { title: 'Webhooks · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/webhooks';

/** Settings > Integrations > Webhooks: the list for a reader; Add, test, pause, resume and delete for a writer. */
export default async function WebhooksPage() {
  const session = await requireSection('webhooks');
  const canWrite = (await getPermissionCheck(session))('integrations.webhooks.write');
  const list = await section('view webhooks', () => listWebhooks(session));
  const choices = canWrite ? eventChoices() : [];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Webhooks"
        description="Business OS calls these addresses when something happens here, for example when an approval is decided. Each request is signed, so the other system can check it came from Business OS."
        actions={
          canWrite ? (
            <div className={area.wideOnly}>
              <AddWebhookButton eventTypes={choices} />
            </div>
          ) : null
        }
      />
      <div className={styles.column}>
        {!list.ok ? (
          <SectionError message={list.message} />
        ) : list.data.length === 0 ? (
          <EmptyState icon="git-branch" title="No webhooks yet">
            Nothing is sent to other systems until a webhook is added.
          </EmptyState>
        ) : (
          <Table caption="Webhooks" minWidth={720}>
            <thead>
              <tr>
                <Th>Webhook</Th>
                <Th>Events</Th>
                <Th>Status</Th>
                <Th>Last delivery</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((w) => {
                const status = SUBSCRIPTION_STATUS[w.status];
                return (
                  <tr key={w.id}>
                    <Th scope="row" className={admin.rowHead}>
                      <CellTitle
                        title={<Link href={`${PATH}/${w.id}`}>{w.name}</Link>}
                        meta={w.url}
                      />
                    </Th>
                    <Td>{w.eventTypes.join(', ')}</Td>
                    <Td>
                      <CellTitle
                        title={<Badge tone={status.tone}>{status.label}</Badge>}
                        note={
                          w.status === 'disabled'
                            ? (w.disabledReason ?? undefined)
                            : w.consecutiveFailures > 0
                              ? `${w.consecutiveFailures} failed in a row`
                              : undefined
                        }
                      />
                    </Td>
                    <Td>
                      {w.lastDelivery === null
                        ? 'None yet'
                        : `${DELIVERY_STATUS[w.lastDelivery.status].label}, ${formatInstant(w.lastDelivery.at)}`}
                    </Td>
                    <Td align="end">
                      {canWrite ? (
                        <div className={area.wideOnly}>
                          <div className={area.rowActions}>
                            <SendTestButton id={w.id} name={w.name} />
                            {w.status === 'active' ? (
                              <PauseButton id={w.id} name={w.name} version={w.version} />
                            ) : (
                              <ResumeButton id={w.id} name={w.name} version={w.version} />
                            )}
                            <DeleteWebhookButton id={w.id} name={w.name} />
                          </div>
                        </div>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </div>
    </Page>
  );
}
