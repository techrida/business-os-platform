import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { Page, PageHeader } from '@/components/ui/page';
import { listDepartments } from '@/lib/api-departments';
import { listPositions } from '@/lib/api-employees';
import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { PositionsTable } from './positions-table';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Positions · Business OS' };
export default async function PositionsPage() {
  const session = await requireSection('people.positions');
  const loaded = await section('view positions', async () => ({
    positions: await listPositions(session, { limit: 200, offset: 0 }),
    departments: (await listDepartments(session, { status: ['active'] })).items,
  }));
  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader title="Positions" description="Job positions in each department." />
      {loaded.ok ? (
        <PositionsTable
          positions={loaded.data.positions.items}
          departments={loaded.data.departments.map(({ id, name }) => ({ id, name }))}
          idempotencyKey={randomUUID()}
        />
      ) : (
        <SectionError message={loaded.message} />
      )}
    </Page>
  );
}
