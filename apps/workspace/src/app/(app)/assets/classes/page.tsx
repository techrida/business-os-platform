import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { listAssetClasses } from '@/lib/api-assets';
import { AssetClassManager } from '../_components/asset-class-manager';
export const dynamic = 'force-dynamic';
export default async function AssetClassesPage() {
  const session = await requireStaffSession('/assets/classes');
  const can = await getPermissionCheck(session);
  if (!can('asset.read'))
    return (
      <Page>
        <PageHeader title="Asset classes" />
        <Alert tone="info">Your roles do not include fixed assets.</Alert>
      </Page>
    );
  const classes = await listAssetClasses(session);
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Assets', href: '/assets' }, { label: 'Asset classes' }]} />
      <PageHeader
        title="Asset classes"
        description={
          <>
            Each class needs its cost, accumulated depreciation and depreciation expense accounts
            before use. Set them on Ledger &gt; Chart of accounts &gt; Roles and links.{' '}
            <Link href="/accounting/accounts?view=links">Roles and links</Link>
          </>
        }
      />
      <AssetClassManager classes={classes} canWrite={can('asset.write')} />
    </Page>
  );
}
