import type { CostCenter } from '@bos/contracts';
import type { Metadata } from 'next';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import { listCostCenters } from '@/lib/api-cost-centres';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import {
  ActivateButton,
  DeactivateButton,
  NewCostCentreButton,
  RenameableCostCentreName,
} from './cost-centre-forms';
import local from './cost-centres.module.css';

export const metadata: Metadata = { title: 'Cost centres · Business OS' };
export const dynamic = 'force-dynamic';

const labelOf = (row: CostCenter): string => `${row.code} ${row.name}`;

function CostCentreTable({ rows, caption }: { rows: readonly CostCenter[]; caption: string }) {
  return (
    <Table caption={caption} className={admin.local ?? ''} minWidth={480}>
      <thead>
        <tr>
          <Th>Code</Th>
          <Th>Name</Th>
          <Th>Status</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id} className={row.active ? undefined : local.inactive}>
            <Th scope="row">{row.code}</Th>
            <Td>
              {row.active ? (
                <RenameableCostCentreName id={row.id} code={row.code} name={row.name} />
              ) : (
                row.name
              )}
            </Td>
            <Td>
              {row.active ? (
                <Badge tone="success">Active</Badge>
              ) : (
                <Badge tone="neutral">Inactive</Badge>
              )}
            </Td>
            <Td align="end">
              <div className={local.rowActions}>
                {row.active ? (
                  <DeactivateButton id={row.id} label={labelOf(row)} />
                ) : (
                  <ActivateButton id={row.id} label={labelOf(row)} />
                )}
              </div>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function CostCentresPage() {
  const session = await requireSection('cost-centres');
  // The list holds active and inactive rows, ordered by name by the API; the page keeps that order.
  const list = await section('view cost centres', () => listCostCenters(session));
  const active = list.ok ? list.data.filter((row) => row.active) : [];
  const inactive = list.ok ? list.data.filter((row) => !row.active) : [];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Cost centres"
        description="The cost centres purchase requests are charged to. Deactivate one you no longer use; requests that already name it keep working."
        actions={<NewCostCentreButton />}
      />
      <div className={styles.column}>
        {!list.ok ? (
          <SectionError message={list.message} />
        ) : (
          <>
            {active.length > 0 ? (
              <CostCentreTable rows={active} caption="Active cost centres" />
            ) : inactive.length > 0 ? (
              <EmptyState title="No active cost centres">
                Purchase requests need an active cost centre. Activate one below or add a new one.
              </EmptyState>
            ) : (
              <EmptyState title="No cost centres yet">
                Purchase requests need a cost centre. Add the first one with New cost centre.
              </EmptyState>
            )}
            {inactive.length > 0 ? (
              <>
                <h2 className={styles.sub}>Inactive</h2>
                <CostCentreTable rows={inactive} caption="Inactive cost centres" />
              </>
            ) : null}
          </>
        )}
      </div>
    </Page>
  );
}
