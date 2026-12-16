import {
  CATALOG_ITEM_TYPES,
  CATALOG_STATUSES,
  pageWindow,
  type CatalogCategoryView,
  type CatalogItemListItem,
  type CatalogItemType,
  type CatalogStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { Table, Td, Th } from '@/components/ui/table';
import { listCatalogCategories, listCatalogItems } from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { money } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';
import { visibleTabs } from '@/lib/registry/assemble';

import { describeError } from '../../settings/admin-errors';
import { ListPager } from '../../invoices/_components/list-pager';
import { ITEM_PAGE_SIZE, ITEM_TYPE_LABEL, NO_ITEM_ACCESS, TRACKING_LABEL } from './copy';
import { ItemsFilters } from './items-filters';

import styles from './items.module.css';

export const metadata: Metadata = { title: 'Items · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/inventory/items';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The URL is the state: repeated `itemType`, `status` and `categoryId`, `q`, `page` and `rows`. */
const LIST = {
  multi: { itemType: CATALOG_ITEM_TYPES, status: CATALOG_STATUSES, categoryId: GUID },
  rows: { allowed: [10, 25, 50, 100], default: ITEM_PAGE_SIZE },
} as const;

function Quiet({ children }: { children: string }) {
  return <span className={styles.quiet}>{children}</span>;
}

function Row({ item }: { item: CatalogItemListItem }) {
  return (
    <tr>
      <Th scope="row">
        <Link href={`${PATH}/${encodeURIComponent(item.id)}`}>{item.code}</Link>
      </Th>
      <Td>
        {item.name}
        {item.status === 'retired' ? (
          <>
            {' '}
            <Badge tone="neutral">Retired</Badge>
          </>
        ) : null}
      </Td>
      <Td nowrap>{ITEM_TYPE_LABEL[item.itemType]}</Td>
      <Td nowrap>{TRACKING_LABEL[item.tracking]}</Td>
      <Td nowrap>{item.unitCode}</Td>
      <Td>{item.categoryName ?? <Quiet>None</Quiet>}</Td>
      <Td align="end" nowrap>
        {item.salePrice !== null ? (
          money(item.salePrice.unitPrice, item.salePrice.currency)
        ) : (
          <Quiet>No price</Quiet>
        )}
      </Td>
      <Td align="end" nowrap>
        {item.itemType !== 'stock' ? null : item.availableQuantity !== null ? (
          item.availableQuantity
        ) : (
          <Quiet>Not counted</Quiet>
        )}
      </Td>
    </tr>
  );
}

export default async function ItemsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  const tabs = visibleTabs('supply.items', can).map((t) => ({ href: t.href, label: t.label }));

  if (!hasGrant(grants, 'catalogue.read')) {
    return (
      <Page>
        <PageHeader title="Items" />
        <Alert
          tone="info"
          role="status"
          title={NO_ITEM_ACCESS}
          actions={
            <LinkButton href="/" variant="secondary">
              Back to the start page
            </LinkButton>
          }
        >
          Ask an administrator if you need to see items.
        </Alert>
      </Page>
    );
  }

  const params = await searchParams;
  const state = readList(params, LIST);
  const { q, page, rows } = state;
  const itemType = state.multi.itemType as CatalogItemType[];
  const picked = state.multi.status as CatalogStatus[];
  const status: CatalogStatus[] = picked.length > 0 ? picked : ['active'];
  const categoryId = state.multi.categoryId;
  const filtersOn =
    q !== undefined || itemType.length > 0 || picked.length > 0 || categoryId.length > 0;

  let items: CatalogItemListItem[] | null = null;
  let total: number | null = null;
  let categories: CatalogCategoryView[] = [];
  let problem: string | null = null;
  let window = pageWindow(page, rows);
  try {
    const fetchPage = () =>
      listCatalogItems(session, {
        ...(q !== undefined ? { q } : {}),
        ...(itemType.length > 0 ? { itemType } : {}),
        ...(categoryId.length > 0 ? { categoryId } : {}),
        status,
        limit: window.limit,
        offset: window.offset,
      });
    const [first, loaded] = await Promise.all([
      fetchPage(),
      listCatalogCategories(session).catch(() => []),
    ]);
    categories = loaded;
    let result = first;
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(page, rows, result.total);
    if (result.items.length === 0 && result.total > 0 && clamped.page !== window.page) {
      window = clamped;
      result = await fetchPage();
    } else {
      window = clamped;
    }
    items = result.items;
    total = result.total;
  } catch (err) {
    problem = describeError(err, 'view items');
  }

  const newButton = hasGrant(grants, 'catalogue.write') ? (
    <LinkButton href={`${PATH}/new`}>New item</LinkButton>
  ) : undefined;
  const mayImport = can('catalogue.write') || can('inventory.adjustment.request');
  const headerActions =
    newButton || mayImport ? (
      <>
        {newButton}
        {mayImport ? (
          <LinkButton href={`${PATH}/import`} variant="secondary">
            Import items
          </LinkButton>
        ) : null}
      </>
    ) : undefined;

  return (
    <Page>
      <PageHeader
        title="Items"
        description="Goods and services you buy, stock and sell."
        actions={headerActions}
      />
      {tabs.length > 1 ? <TabNav label="Items" items={tabs} activeHref={PATH} /> : null}
      <ItemsFilters
        itemType={itemType}
        status={picked}
        categoryId={categoryId}
        categories={categories.map((c) => ({ value: c.id, label: c.name }))}
        rows={rows !== ITEM_PAGE_SIZE ? rows : undefined}
      />
      {items !== null && total !== null ? (
        <ResultCount shown={items.length} total={total} noun="item" />
      ) : null}
      {problem !== null ? (
        <Alert tone="error" role="alert" title="Items did not load">
          {problem}
        </Alert>
      ) : items !== null && items.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No items match"
            icon="search"
            action={
              <LinkButton href={clearFiltersHref(PATH, params, LIST)} variant="secondary">
                Clear filters
              </LinkButton>
            }
          >
            Check the spelling, or clear the filters to see every active item.
          </EmptyState>
        ) : (
          <EmptyState title="No items yet">Add the goods and services you buy and sell.</EmptyState>
        )
      ) : items !== null && total !== null ? (
        <div className={styles.results}>
          <Table caption="Items" minWidth={900}>
            <thead>
              <tr>
                <Th>Code</Th>
                <Th>Name</Th>
                <Th>Type</Th>
                <Th>Tracking</Th>
                <Th>Unit</Th>
                <Th>Category</Th>
                <Th align="end">Price</Th>
                <Th align="end">Available</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <Row key={item.id} item={item} />
              ))}
            </tbody>
          </Table>
          <ListPager
            pathname={PATH}
            current={params}
            window={window}
            total={total}
            label="Items pages"
          />
        </div>
      ) : null}
    </Page>
  );
}
