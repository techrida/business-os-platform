import type { CatalogItemView } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { isGuid } from '@/components/p2/customers/format';
import { getCatalogItem } from '@/lib/api-catalogue';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { money } from '@/lib/kernel-format';

import { describeError } from '../../../settings/admin-errors';
import { AddPriceDialog } from '../_components/add-price-dialog';
import { ItemPrices } from '../_components/item-prices';
import { ItemStatusButton } from '../_components/item-status-button';
import { ItemRecentMovements } from '../_components/item-recent-movements';
import { ItemStockPanel } from '../_components/item-stock-panel';
import { ItemReorderPanel } from '../_components/item-reorder-panel';
import { ITEM_TYPE_LABEL, NO_ITEM_ACCESS, TRACKING_LABEL } from '../copy';

import styles from '../items.module.css';

export const metadata: Metadata = { title: 'Item · Business OS' };
export const dynamic = 'force-dynamic';

const statusOf = (err: unknown): number | null =>
  typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
    ? err.status
    : null;

const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

function factsOf(item: CatalogItemView): Fact[] {
  const quiet = (text: string) => <span className={styles.quiet}>{text}</span>;
  const facts: Fact[] = [
    { key: 'type', label: 'Type', value: ITEM_TYPE_LABEL[item.itemType] },
    { key: 'tracking', label: 'Tracking', value: TRACKING_LABEL[item.tracking] },
    { key: 'unit', label: 'Unit', value: item.unitCode },
    { key: 'category', label: 'Category', value: item.categoryName ?? quiet('None') },
    { key: 'hs', label: 'HS code', value: item.hsCode ?? quiet('None') },
    {
      key: 'tax',
      label: 'Tax code',
      value: item.defaultTaxCodeId !== null ? 'Set' : quiet('None'),
    },
    { key: 'brand', label: 'Brand', value: item.brand ?? quiet('None') },
    { key: 'model', label: 'Model', value: item.model ?? quiet('None') },
    {
      key: 'warranty',
      label: 'Warranty',
      value:
        item.warrantyMonths === null
          ? quiet('None')
          : `${item.warrantyMonths} ${item.warrantyMonths === 1 ? 'month' : 'months'}`,
    },
    { key: 'sold', label: 'Sold', value: yesNo(item.isSold) },
    { key: 'purchased', label: 'Purchased', value: yesNo(item.isPurchased) },
  ];
  // Present only for people who may see costs: the API leaves the key out for everyone else.
  if ('standardCost' in item && item.standardCost !== undefined) {
    facts.push({
      key: 'cost',
      label: 'Standard cost',
      value: item.standardCost === null ? quiet('None') : money(item.standardCost, 'NPR'),
    });
  }
  return facts;
}

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/inventory/items/${id}`);
  const grants = await getGrants(session);
  const crumbs = (label: string) => (
    <Breadcrumb items={[{ label: 'Items', href: '/inventory/items' }, { label }]} />
  );

  if (!hasGrant(grants, 'catalogue.read')) {
    return (
      <Page>
        {crumbs('Item')}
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

  let item: CatalogItemView;
  try {
    item = await getCatalogItem(session, id);
  } catch (err) {
    if (statusOf(err) === 404) notFound();
    return (
      <Page>
        {crumbs('Item')}
        <Alert
          tone="error"
          role="alert"
          title="The item did not load"
          actions={<a href={`/inventory/items/${encodeURIComponent(id)}`}>Try again</a>}
        >
          {describeError(err, 'view items')}
        </Alert>
      </Page>
    );
  }

  const actions =
    item.can.edit || item.can.price || item.can.retire || item.can.restore ? (
      <div className={styles.headerActions}>
        {item.can.edit ? (
          <LinkButton
            href={`/inventory/items/${encodeURIComponent(item.id)}/edit`}
            variant="secondary"
          >
            Edit
          </LinkButton>
        ) : null}
        {item.can.price ? <AddPriceDialog itemId={item.id} /> : null}
        {item.can.retire || item.can.restore ? <ItemStatusButton item={item} /> : null}
      </div>
    ) : undefined;

  return (
    <Page>
      {crumbs(item.code)}
      <PageHeader
        title={`${item.code} ${item.name}`}
        description={
          <span className={styles.description}>
            {ITEM_TYPE_LABEL[item.itemType]}
            {item.status === 'retired' ? <Badge tone="neutral">Retired</Badge> : null}
          </span>
        }
        actions={actions}
      />
      <div className={styles.stack}>
        <Panel title="Details">
          <FactList facts={factsOf(item)} />
          {item.description !== null ? <p>{item.description}</p> : null}
        </Panel>
        <Panel title="Prices">
          <ItemPrices prices={item.prices} />
        </Panel>
        <ItemStockPanel itemId={item.id} itemType={item.itemType} />
        <ItemReorderPanel itemId={item.id} itemType={item.itemType} />
        {item.itemType === 'stock' ? (
          <Panel title="Recent movements">
            <ItemRecentMovements itemId={item.id} itemType={item.itemType} />
          </Panel>
        ) : null}
      </div>
    </Page>
  );
}
