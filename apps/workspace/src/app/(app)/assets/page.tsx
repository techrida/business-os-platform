import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { listAssetClasses, listAssets } from '@/lib/api-assets';
import { AssetFilters } from './_components/asset-filters';
import { AssetTable } from './_components/asset-table';
export const dynamic = 'force-dynamic';
export default async function AssetsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/assets');
  const can = await getPermissionCheck(session);
  if (!can('asset.read'))
    return (
      <Page>
        <PageHeader title="Assets" />
        <Alert tone="info">Your roles do not include fixed assets.</Alert>
      </Page>
    );
  const q = await searchParams;
  const first = (x: string | string[] | undefined) => (Array.isArray(x) ? x[0] : x);
  const status = first(q.status);
  const classId = first(q.assetClassId);
  const holderKind = first(q.holderKind);
  const text = first(q.q);
  const page = Math.max(1, Number(first(q.page) || 1) || 1);
  const [classes, results] = await Promise.all([
    listAssetClasses(session),
    listAssets(session, {
      status:
        status === 'draft' || status === 'active' || status === 'disposed' ? status : undefined,
      assetClassId: classId,
      q: text,
      holderKind:
        holderKind === 'employee' || holderKind === 'department' || holderKind === 'location'
          ? holderKind
          : undefined,
      limit: 25,
      offset: (page - 1) * 25,
    }),
  ]);
  const exportParams = new URLSearchParams();
  for (const [k, v] of [
    ['status', status],
    ['assetClassId', classId],
    ['holderKind', holderKind],
    ['q', text],
  ] as const)
    if (v) exportParams.set(k, v);
  return (
    <Page>
      <PageHeader
        title="Assets"
        actions={
          <>
            <LinkButton href="/assets/classes" variant="secondary">
              Asset classes
            </LinkButton>
            <LinkButton href="/assets/depreciation" variant="secondary">
              Depreciation
            </LinkButton>
            <LinkButton
              href={`/assets/export${exportParams.size ? `?${exportParams.toString()}` : ''}`}
              variant="secondary"
            >
              Export CSV
            </LinkButton>
            {can('asset.write') ? <LinkButton href="/assets/new">Add asset</LinkButton> : null}
          </>
        }
      />
      <AssetFilters classes={classes} status={status} classId={classId} holderKind={holderKind} />
      {results.items.length ? (
        <AssetTable items={results.items} />
      ) : (
        <EmptyState title="No assets yet." />
      )}
      {results.total > 25 ? (
        <nav aria-label="Asset pages">
          <Link href={`/assets?page=${page + 1}`}>Next page</Link>
        </nav>
      ) : null}
    </Page>
  );
}
