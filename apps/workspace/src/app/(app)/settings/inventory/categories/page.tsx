import type { CatalogCategoryView } from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import { listCatalogCategories } from '@/lib/api-catalogue';

import { CATALOG_STATUS_LABEL } from '../../../inventory/items/copy';
import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';
import { CategoryDialog, CategoryStatusButton } from './_components/category-dialog';
import styles from './categories.module.css';

export const metadata: Metadata = { title: 'Item categories · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ItemCategoriesPage(): Promise<ReactElement> {
  const session = await requireSection('inventory-categories');
  let categories: CatalogCategoryView[] | null = null;
  let problem: string | null = null;
  try {
    categories = await listCatalogCategories(session);
  } catch (err) {
    problem = describeError(err, 'view item categories');
  }
  const active = (categories ?? []).filter((c) => c.status === 'active');
  const nameOf = new Map((categories ?? []).map((c) => [c.id, c.name]));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Item categories"
        description="Groups of items that share accounts and reports."
        actions={<CategoryDialog mode="create" categories={active} />}
      />
      {problem !== null ? (
        <Alert tone="error" role="alert" title="Item categories did not load">
          {problem}
        </Alert>
      ) : categories !== null && categories.length === 0 ? (
        <EmptyState title="No categories yet">Add a category before adding stock items.</EmptyState>
      ) : categories !== null ? (
        <Table caption="Item categories" minWidth={560}>
          <thead>
            <tr>
              <Th>Code</Th>
              <Th>Name</Th>
              <Th align="end">Items</Th>
              <Th>Status</Th>
              <Th pinned>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => {
              const parent = c.parentId !== null ? nameOf.get(c.parentId) : undefined;
              return (
                <tr key={c.id}>
                  <Td nowrap>{c.code}</Td>
                  <Td>
                    {c.name}
                    {parent !== undefined ? <span className={styles.note}>In {parent}</span> : null}
                  </Td>
                  <Td align="end">{c.itemCount}</Td>
                  <Td nowrap>
                    <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>
                      {CATALOG_STATUS_LABEL[c.status]}
                    </Badge>
                  </Td>
                  <Td pinned>
                    <div className={styles.rowActions}>
                      {c.status === 'active' ? (
                        <CategoryDialog mode="edit" category={c} categories={active} />
                      ) : null}
                      <CategoryStatusButton category={c} />
                    </div>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}
    </Page>
  );
}
