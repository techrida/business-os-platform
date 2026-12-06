import type { WarehouseView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import { TabNav } from '@/components/ui/tab-nav';
import { listWarehouses } from '@/lib/api-warehouses';
import { getPermissionCheck } from '@/lib/live-permissions';
import { visibleTabs } from '@/lib/registry/assemble';

import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { WarehouseDialog } from './_components/warehouse-dialog';
import local from './warehouses.module.css';

export const metadata: Metadata = { title: 'Warehouses · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/inventory/warehouses';

function WarehouseTable({ rows }: { rows: readonly WarehouseView[] }) {
  return (
    <Table caption="Warehouses" minWidth={640}>
      <thead>
        <tr>
          <Th>Code</Th>
          <Th>Name</Th>
          <Th>Address</Th>
          <Th>Locations</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => (
          <tr key={w.id} className={w.status === 'retired' ? local.retired : undefined}>
            <Th scope="row">
              <Link href={`${PATH}/${w.id}`}>{w.code}</Link>
            </Th>
            <Td>
              {w.name}
              {w.isDefault ? (
                <>
                  {' '}
                  <Badge tone="info">Default</Badge>
                </>
              ) : null}
            </Td>
            <Td>
              {w.address ? `${w.address.line}, ${w.address.city}` : <span>Not given</span>}
            </Td>
            <Td>{w.locations.filter((l) => l.status === 'active').length}</Td>
            <Td>
              {w.status === 'active' ? (
                <Badge tone="success">Active</Badge>
              ) : (
                <Badge tone="neutral">Retired</Badge>
              )}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function WarehousesPage() {
  const session = await requireSection('inventory-warehouses');
  const can = await getPermissionCheck(session);
  const tabs = visibleTabs('supply.items', can).map((t) => ({ href: t.href, label: t.label }));
  const list = await section('view warehouses', () => listWarehouses(session, {}));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Warehouses"
        description="Warehouses and the locations inside them. Stock is received into a warehouse's locations."
        actions={<WarehouseDialog mode="create" />}
      />
      {tabs.length > 1 ? <TabNav label="Items" items={tabs} activeHref={PATH} /> : null}
      {!list.ok ? (
        <SectionError message={list.message} />
      ) : list.data.length === 0 ? (
        <EmptyState title="No warehouses yet">
          Add the warehouse stock is received into. The first one becomes the default.
        </EmptyState>
      ) : (
        <WarehouseTable rows={list.data} />
      )}
    </Page>
  );
}
