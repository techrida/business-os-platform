import { PUBLIC_API_PERMISSIONS, type ApiClientDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listApiClients } from '@/lib/api-api-clients';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { formatInstant } from '../../format';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import area from '../integrations.module.css';
import { NewApiClientButton, RevokeApiClientButton } from './api-client-forms';

export const metadata: Metadata = { title: 'API clients · Business OS' };
export const dynamic = 'force-dynamic';

const STATUS: Record<
  ApiClientDto['status'],
  { label: string; tone: 'success' | 'neutral' | 'warning' }
> = {
  active: { label: 'Active', tone: 'success' },
  revoked: { label: 'Revoked', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'warning' },
};

/** Settings > Integrations > API clients: the list for a reader; Create and Revoke for a holder of `.write`. */
export default async function ApiClientsPage() {
  const session = await requireSection('api-clients');
  const canWrite = (await getPermissionCheck(session))('integrations.api_clients.write');
  const list = await section('view API clients', () => listApiClients(session));
  const labelOf = (key: string) => PUBLIC_API_PERMISSIONS.find((p) => p.key === key)?.label ?? key;

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="API clients"
        description="Other systems, such as the company website, send data to Business OS with an API client's token. Each client may do only what is ticked for it."
        actions={
          canWrite ? (
            <div className={area.wideOnly}>
              <NewApiClientButton permissions={PUBLIC_API_PERMISSIONS} />
            </div>
          ) : null
        }
      />
      <div className={styles.column}>
        {!list.ok ? (
          <SectionError message={list.message} />
        ) : list.data.length === 0 ? (
          <EmptyState icon="shield-check" title="No API clients yet">
            Create one when another system needs to send data to Business OS.
          </EmptyState>
        ) : (
          <Table caption="API clients" minWidth={640}>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>May do</Th>
                <Th>Last used</Th>
                <Th>Status</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((c) => (
                <tr key={c.id}>
                  <Th scope="row" className={admin.rowHead}>
                    <CellTitle
                      title={c.name}
                      meta={
                        c.expiresAt === null ? 'No expiry' : `Expires ${formatInstant(c.expiresAt)}`
                      }
                      note={`Up to ${c.requestsPerMinute} requests a minute, ${c.requestsPerDay} a day`}
                    />
                  </Th>
                  <Td>{c.permissionKeys.map(labelOf).join(', ')}</Td>
                  <Td nowrap>{c.lastUsedAt === null ? 'Never' : formatInstant(c.lastUsedAt)}</Td>
                  <Td>
                    <CellTitle
                      title={<Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>}
                      note={
                        c.status === 'revoked' && c.revokedAt !== null
                          ? `Revoked ${formatInstant(c.revokedAt)}`
                          : undefined
                      }
                    />
                  </Td>
                  <Td align="end">
                    {canWrite && c.status === 'active' ? (
                      <div className={area.wideOnly}>
                        <RevokeApiClientButton id={c.id} name={c.name} />
                      </div>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </Page>
  );
}
