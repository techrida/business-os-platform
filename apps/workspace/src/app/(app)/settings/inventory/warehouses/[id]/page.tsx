import type { WarehouseView } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { getWarehouse } from '@/lib/api-warehouses';

import { BackToSettings } from '../../../_components/back-link';
import admin from '../../../admin.module.css';
import { describeError } from '../../../admin-errors';
import { requireSection } from '../../../guard';
import { SectionError } from '../../../ui';
import { LocationDialog, LocationStatusButton } from '../_components/location-dialog';
import { RetireWarehouseButton, WarehouseDialog } from '../_components/warehouse-dialog';
import { KIND_LABEL } from '../copy';
import local from '../warehouses.module.css';

export const metadata: Metadata = { title: 'Warehouse · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/inventory/warehouses';

export default async function WarehousePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSection('inventory-warehouses', `${PATH}/${id}`);

  let w: WarehouseView;
  try {
    w = await getWarehouse(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <Breadcrumb items={[{ label: 'Warehouses', href: PATH }, { label: 'Warehouse' }]} />
        <PageHeader title="Warehouse" />
        <SectionError message={describeError(err, 'view warehouses')} />
      </Page>
    );
  }

  const active = w.status === 'active';
  const label = `${w.code} ${w.name}`;
  const addressText = w.address ? `${w.address.line}, ${w.address.city}` : 'No address';

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <Breadcrumb items={[{ label: 'Warehouses', href: PATH }, { label }]} />
      <PageHeader
        title={label}
        description={
          active ? (
            addressText
          ) : (
            <>
              {addressText} <Badge tone="neutral">Retired</Badge>
            </>
          )
        }
        actions={
          active ? (
            <div className={local.headerActions}>
              <WarehouseDialog mode="edit" warehouse={w} />
              <LocationDialog mode="create" warehouseId={w.id} />
              <RetireWarehouseButton
                id={w.id}
                label={label}
                expectedVersion={w.version}
                isDefault={w.isDefault}
              />
            </div>
          ) : undefined
        }
      />
      <Panel title="Locations">
        {w.locations.length === 0 ? (
          <EmptyState title="No locations yet">
            Add a storage location with Add location.
          </EmptyState>
        ) : (
          <Table caption="Locations of this warehouse" minWidth={520}>
            <thead>
              <tr>
                <Th>Code</Th>
                <Th>Name</Th>
                <Th>Kind</Th>
                <Th>Status</Th>
                <Th align="end">
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {w.locations.map((l) => (
                <tr key={l.id} className={l.status === 'retired' ? local.retired : undefined}>
                  <Th scope="row">{l.code}</Th>
                  <Td>{l.name}</Td>
                  <Td>{KIND_LABEL[l.kind]}</Td>
                  <Td>
                    {l.status === 'active' ? (
                      <Badge tone="success">Active</Badge>
                    ) : (
                      <Badge tone="neutral">Retired</Badge>
                    )}
                  </Td>
                  <Td align="end">
                    {active ? (
                      <div className={local.rowActions}>
                        <LocationDialog mode="edit" warehouseId={w.id} location={l} />
                        <LocationStatusButton warehouseId={w.id} location={l} />
                      </div>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </Page>
  );
}
