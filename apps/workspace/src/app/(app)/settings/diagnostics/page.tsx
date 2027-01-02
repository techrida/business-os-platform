import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { RawParams } from '@/lib/list-params';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { DiagnosticsClient } from './diagnostics-client';
import { readSafeFilters } from './_lib/query';

export const metadata: Metadata = { title: 'Diagnostics · Settings · Business OS' };
export const dynamic = 'force-dynamic';

export default async function DiagnosticsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const params = await searchParams;
  const session = await requireSection('diagnostics', '/settings/diagnostics');
  const can = await getPermissionCheck(session);
  const initialFilters = readSafeFilters(params);

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Testing diagnostics"
        description="Restricted event timeline and policy controls. Requires a live Founder permission, explicit operator enrollment (DIAG_OPERATOR_SUBS) and a recent sign-in for values, export and policy changes."
      />
      <div className={styles.column}>
        <DiagnosticsClient
          initialFilters={initialFilters}
          canExport={can('diagnostics.export')}
          canManage={can('diagnostics.manage')}
          canValues={can('diagnostics.values.read')}
        />
      </div>
    </Page>
  );
}
