import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { getAsset } from '@/lib/api-assets';
import { listEmployees } from '@/lib/api-employees';
import { listDepartments } from '@/lib/api-departments';
import { todayInKathmandu } from '../../settings/format';
import { AssetDetail } from '../_components/asset-detail';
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
    </Page>
  );
}
