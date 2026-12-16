import type { ReportLayoutKind } from '@bos/contracts';
import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getReportLayout, listReportLayouts } from '@/lib/api-gl-reports';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { LayoutEditor } from './layout-editor';
import { LayoutList } from './layout-list';

export const metadata: Metadata = { title: 'Report layouts · Business OS' };
export const dynamic = 'force-dynamic';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly ReportLayoutKind[] = ['profit_and_loss', 'balance_sheet', 'cash_flow'];

export default async function ReportLayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ layout?: string }>;
}) {
  const session = await requireSection('report-layouts');
  const can = await getPermissionCheck(session);
  const canEdit = can('settings.finance.write');
  const params = await searchParams;
  const requestedId =
    typeof params.layout === 'string' && GUID.test(params.layout) ? params.layout : null;
  const layouts = await section('view report layouts', () => listReportLayouts(session));

  if (!layouts.ok) {
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <PageHeader
          title="Report layouts"
          description="The lines of the profit and loss, balance sheet and cash flow."
        />
        <div className={styles.column}>
          <Panel title="Report layouts">
            <SectionError message={layouts.message} />
          </Panel>
        </div>
      </Page>
    );
  }

  const detail = requestedId
    ? await section('view the layout', () => getReportLayout(session, requestedId))
    : null;
  const idempotencyKeys = Object.fromEntries(KINDS.map((kind) => [kind, randomUUID()])) as Record<
    ReportLayoutKind,
    string
  >;
  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Report layouts"
        description="The lines of the profit and loss, balance sheet and cash flow."
      />
      <div className={styles.column}>
        <LayoutList
          layouts={layouts.data}
          canEdit={canEdit}
          selectedId={requestedId}
          idempotencyKeys={idempotencyKeys}
        />
        {detail ? (
          detail.ok ? (
            <LayoutEditor
              key={`${detail.data.id}:${detail.data.version}`}
              layout={detail.data}
              canEdit={canEdit}
              idempotencyKey={randomUUID()}
            />
          ) : (
            <Panel title="Layout">
              <Alert tone="error" role="alert">
                {detail.message}
              </Alert>
            </Panel>
          )
        ) : null}
      </div>
    </Page>
  );
}
