import type { CatalogCategoryView, CatalogItemOptions } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getCatalogItemOptions, listCatalogCategories } from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { describeError } from '../../../settings/admin-errors';
import { ItemForm } from '../_components/item-form';

export const metadata: Metadata = { title: 'New item · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewItemPage() {
  const session = await requireStaffSession('/inventory/items/new');
  const grants = await getGrants(session);
  const crumbs = (
    <Breadcrumb items={[{ label: 'Items', href: '/inventory/items' }, { label: 'New item' }]} />
  );

  if (!hasGrant(grants, 'catalogue.write')) {
    return (
      <Page>
        {crumbs}
        <PageHeader title="New item" />
        <Alert
          tone="info"
          role="status"
          title="Your roles do not include adding items."
          actions={
            <LinkButton href="/inventory/items" variant="secondary">
              Back to items
            </LinkButton>
          }
        >
          Ask an administrator if you need to.
        </Alert>
      </Page>
    );
  }

  let loaded: { options: CatalogItemOptions; categories: CatalogCategoryView[] } | null = null;
  let problem: string | null = null;
  try {
    const [options, categories] = await Promise.all([
      getCatalogItemOptions(session),
      listCatalogCategories(session, ['active']),
    ]);
    loaded = { options, categories };
  } catch (err) {
    problem = describeError(err, 'add items');
  }

  return (
    <Page>
      {crumbs}
      <PageHeader title="New item" description="Goods and services you buy, stock and sell." />
      {loaded !== null ? (
        <ItemForm
          mode="create"
          options={loaded.options}
          categories={loaded.categories}
          showCost={hasGrant(grants, 'inventory.cost.read')}
        />
      ) : (
        <Alert tone="error" role="alert" title="The item form did not load">
          {problem}
        </Alert>
      )}
    </Page>
  );
}
