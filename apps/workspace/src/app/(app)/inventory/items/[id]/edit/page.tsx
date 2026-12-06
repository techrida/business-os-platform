import type { CatalogCategoryView, CatalogItemOptions, CatalogItemView } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { isGuid } from '@/components/p2/customers/format';
import { getCatalogItem, getCatalogItemOptions, listCatalogCategories } from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { describeError } from '../../../../settings/admin-errors';
import { ItemForm } from '../../_components/item-form';

export const metadata: Metadata = { title: 'Edit item · Business OS' };
export const dynamic = 'force-dynamic';

const statusOf = (err: unknown): number | null =>
  typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
    ? err.status
    : null;

export default async function EditItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/inventory/items/${id}/edit`);
  const grants = await getGrants(session);
  const itemHref = `/inventory/items/${encodeURIComponent(id)}`;

  if (!hasGrant(grants, 'catalogue.write')) {
    return (
      <Page>
        <Breadcrumb
          items={[{ label: 'Items', href: '/inventory/items' }, { label: 'Edit item' }]}
        />
        <PageHeader title="Edit item" />
        <Alert
          tone="info"
          role="status"
          title="Your roles do not include changing items."
          actions={
            <LinkButton href={itemHref} variant="secondary">
              Back to the item
            </LinkButton>
          }
        >
          Ask an administrator if you need to.
        </Alert>
      </Page>
    );
  }

  let loaded: {
    item: CatalogItemView;
    options: CatalogItemOptions;
    categories: CatalogCategoryView[];
  } | null = null;
  let problem: string | null = null;
  try {
    const [item, options, active] = await Promise.all([
      getCatalogItem(session, id),
      getCatalogItemOptions(session),
      listCatalogCategories(session, ['active']),
    ]);
    // A retired category the item still sits in stays offered, so saving does not move the item out of it.
    const own =
      item.categoryId !== null && !active.some((c) => c.id === item.categoryId)
        ? (await listCatalogCategories(session)).filter((c) => c.id === item.categoryId)
        : [];
    loaded = { item, options, categories: [...active, ...own] };
  } catch (err) {
    if (statusOf(err) === 404) notFound();
    problem = describeError(err, 'change items');
  }

  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Items', href: '/inventory/items' },
          ...(loaded !== null ? [{ label: loaded.item.code, href: itemHref }] : []),
          { label: 'Edit item' },
        ]}
      />
      <PageHeader
        title="Edit item"
        description={loaded !== null ? `${loaded.item.code} ${loaded.item.name}` : undefined}
      />
      {loaded !== null ? (
        <ItemForm
          mode="edit"
          item={loaded.item}
          options={loaded.options}
          categories={loaded.categories}
          showCost={hasGrant(grants, 'inventory.cost.read')}
        />
      ) : (
        <Alert tone="error" role="alert" title="The item did not load">
          {problem}
        </Alert>
      )}
    </Page>
  );
}
