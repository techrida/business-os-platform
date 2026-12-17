import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { FactList, Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { getAsset } from '@/lib/api-assets';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { getAssetDepreciationSchedule, getAssetDisposal } from '@/lib/api-asset-depreciation';
import { listEmployees } from '@/lib/api-employees';
import { listDepartments } from '@/lib/api-departments';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { todayInKathmandu } from '../../settings/format';
import { AssetDetail } from '../_components/asset-detail';
import { DepreciationSchedule } from './depreciation-schedule';
import { DisposeDialog } from './dispose-dialog';
export const dynamic = 'force-dynamic';
export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/assets/${id}`);
  const can = await getPermissionCheck(session);
  if (!can('asset.read'))
    return (
      <Page>
        <PageHeader title="Asset" />
        <Alert tone="info">Your roles do not include fixed assets.</Alert>
      </Page>
    );
  let asset;
  try {
    asset = await getAsset(session, id);
  } catch {
    notFound();
  }
  const canWrite = can('asset.write') && asset.status !== 'disposed';
  const [employeePage, departmentPage] = canWrite
    ? await Promise.all([
        listEmployees(session, { status: ['onboarding', 'active'], limit: 200 }).catch(() => ({
          items: [],
        })),
        listDepartments(session, { status: ['active'] }).catch(() => ({ items: [] })),
      ])
    : [{ items: [] }, { items: [] }];
  const [schedule, disposal, bankAccounts] = await Promise.all([
    getAssetDepreciationSchedule(session, id),
    getAssetDisposal(session, id),
    can('asset.depreciate') ? listCompanyBankAccounts(session) : Promise.resolve([]),
  ]);
  const disposalApproval = disposal?.approvalRequestId
    ? await loadRecordApproval(session, disposal.approvalRequestId)
    : null;
  const employees = employeePage.items.map((e) => ({
    id: e.id,
    name: e.displayName,
    employeeNo: e.employeeNo ?? '',
    positionTitle: e.positionTitle,
  }));
  const departments = departmentPage.items.map((d) => ({ id: d.id, name: d.name }));
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Assets', href: '/assets' }, { label: asset.number }]} />
      <PageHeader title={`${asset.number} · ${asset.name}`} />
      <AssetDetail
        asset={asset}
        employees={employees}
        departments={departments}
        canWrite={canWrite}
        today={todayInKathmandu()}
      />
      <DepreciationSchedule schedule={schedule} numberSystems={await getNumberSystems()} />
      {asset.status === 'active' &&
      can('asset.depreciate') &&
      (disposal === null || disposal.status === 'rejected') ? (
        <DisposeDialog
          assetId={asset.id}
          version={asset.version}
          bankAccounts={bankAccounts.map(({ id, name }) => ({ id, name }))}
          today={todayInKathmandu()}
          idempotencyKey={randomUUID()}
        />
      ) : null}
      {disposal ? (
        <Panel title="Disposal">
          <FactList
            facts={[
              {
                key: 'kind',
                label: 'Type',
                value: { sale: 'Sale', scrap: 'Scrap', loss: 'Loss' }[disposal.kind],
              },
              { key: 'date', label: 'Date', value: when(disposal.disposedOn, 'date') },
              { key: 'proceeds', label: 'Proceeds', value: money(disposal.proceeds, 'NPR') },
              {
                key: 'status',
                label: 'Status',
                value: {
                  pending_approval: 'Waiting for approval',
                  posted: 'Disposed',
                  rejected: 'Rejected',
                  draft: 'Draft',
                }[disposal.status],
              },
              ...(disposal.status === 'posted'
                ? [
                    {
                      key: 'gain-loss',
                      label: 'Gain or loss',
                      value: money(disposal.gainLossNpr ?? '0.00', 'NPR'),
                    },
                  ]
                : []),
            ]}
          />
          {disposalApproval ? (
            <RecordApprovalPanel
              approval={disposalApproval.approval}
              canDecide={disposalApproval.canDecide}
              idempotencyKey={randomUUID()}
              reloadHref={`/assets/${id}`}
              title="Approval"
            />
          ) : null}
        </Panel>
      ) : null}
    </Page>
  );
}
