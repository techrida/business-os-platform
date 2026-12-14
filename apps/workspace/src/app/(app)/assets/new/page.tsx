import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { getPermissionCheck } from '@/lib/live-permissions';
import { requireStaffSession } from '@/lib/bff';
import { listAssetClasses, searchAssetSources } from '@/lib/api-assets';
import { AssetForm } from '../_components/asset-form';
export const dynamic = 'force-dynamic';
export default async function NewAssetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/assets/new');
  const can = await getPermissionCheck(session);
  if (!can('asset.write'))
    return (
      <Page>
        <PageHeader title="Add asset" />
        <Alert tone="info">Your roles do not let you add assets.</Alert>
      </Page>
    );
  const q = await searchParams;
  const val = (k: string) => {
    const x = q[k];
    return Array.isArray(x) ? x[0] : x;
  };
  const text = val('q') ?? '';
  const [classes, candidates] = await Promise.all([
    listAssetClasses(session),
    text.trim().length >= 2 ? searchAssetSources(session, text) : Promise.resolve([]),
  ]);
  const keys = ['receiptSerialId', 'receiptLineId', 'vendorBillLineId', 'purchaseOrderLineId'];
  const prefill: Record<string, string | undefined> = {
    name: val('name'),
    serialNo: val('serialNo'),
    cost: val('cost'),
    sourceDocumentNumber: val('sourceDocumentNumber'),
  };
  for (const key of keys) prefill[key] = val(key);
  const linked = keys.some((k) => prefill[k]);
  return (
    <Page width="narrow">
      <PageHeader
        title="Add asset"
        actions={
          <LinkButton href="/assets" variant="secondary">
            Assets
          </LinkButton>
        }
      />
      <form method="get" action="/assets/new" noValidate>
        <label>
          Find a received serial number or a bill{' '}
          <input name="q" minLength={2} defaultValue={text} />
        </label>
        <button type="submit">Search</button>
      </form>
      {text.length >= 2 ? (
        candidates.length ? (
          candidates.map((c, i) => {
            const params = new URLSearchParams();
            for (const k of keys) {
              const v = c[k as keyof typeof c];
              if (typeof v === 'string') params.set(k, v);
            }
            params.set('name', c.serialNo ?? c.description);
            params.set('sourceDocumentNumber', c.documentNumber || 'serial');
            if (c.serialNo) params.set('serialNo', c.serialNo);
            if (c.amount) params.set('cost', c.amount);
            return (
              <p key={`${c.kind}-${i}`}>
                {c.kind === 'receipt_serial' ? 'Serial' : 'Bill line'} ·{' '}
                {c.serialNo ?? c.description} · {c.documentNumber}
                {c.amount ? ` · ${c.amount}` : ''}
                {c.available ? (
                  <Link href={`/assets/new?${params}`}> Use</Link>
                ) : (
                  ' Already registered'
                )}
              </p>
            );
          })
        ) : (
          <EmptyState title="Nothing matches." />
        )
      ) : null}
      {linked ? (
        <p>
          Linked to{' '}
          {prefill.sourceDocumentNumber ?? (prefill.receiptSerialId ? 'serial' : 'source line')} ·{' '}
          <Link href="/assets/new">Remove link</Link>
        </p>
      ) : null}
      <AssetForm classes={classes} prefill={prefill} />
    </Page>
  );
}
