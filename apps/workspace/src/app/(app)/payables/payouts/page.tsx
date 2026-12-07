import {
  DEFAULT_ROWS,
  PAYOUT_STATUSES,
  PayoutStatusSchema,
  ROWS_OPTIONS,
  pageWindow,
  type Permission,
} from '@bos/contracts';
import type { Metadata } from 'next';

import layout from '@/components/p3/list.module.css';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { listPayouts, type Payout } from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { readList } from '@/lib/list-params';
import { visibleTabs } from '@/lib/registry/assemble';

import { ListPager } from '../../invoices/_components/list-pager';
import { PayoutFilters } from './_components/payout-filters';
import { PayoutTable } from './_components/payout-table';
import { payoutFailure } from './_lib/failure';
import { PAYOUT_STATUS } from './_lib/model';

export const metadata: Metadata = { title: 'Payments made · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payables/payouts';
const LIST = {
  multi: { status: PAYOUT_STATUSES },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function PayoutsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const grants = await getGrants(session);
  const may =
    hasGrant(grants, 'payables.payout.record') || hasGrant(grants, 'payables.payout.confirm');
  if (!may)
    return (
      <Page>
        <Alert tone="info" role="alert">
          Your roles do not include payments made.
        </Alert>
      </Page>
    );
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  const numberSystemsRead = getNumberSystems();
  const params = await searchParams;
  const list = readList(params, LIST);
  const status = PayoutStatusSchema.array().parse(list.multi.status);
  let window = pageWindow(list.page, list.rows);
  let items: Payout[] = [];
  let total = 0;
  let failure: string | null = null;
  try {
    const result = await listPayouts(session, {
      status,
      ...(list.q !== undefined ? { q: list.q } : {}),
      limit: window.limit,
      offset: window.offset,
    });
    items = result.items;
    total = result.total;
    window = pageWindow(list.page, list.rows, total);
  } catch (err) {
    failure = payoutFailure(err).message;
  }
  const numberSystems = await numberSystemsRead;
  return (
    <Page>
      <PageHeader title="Payments made" />
      <TabNav
        label="Finance"
        items={visibleTabs('core.payments', can).map((t) => ({ href: t.href, label: t.label }))}
        activeHref={PATH}
      />
      <PayoutFilters
        statusOptions={PAYOUT_STATUSES.map((value) => ({
          value,
          label: PAYOUT_STATUS[value].text,
        }))}
        status={status}
        rows={typeof params.rows === 'string' ? params.rows : undefined}
      />
      {failure !== null ? (
        <Alert tone="error" role="alert">
          {failure}
        </Alert>
      ) : (
        <div className={layout.results}>
          <PayoutTable
            items={items}
            total={total}
            page={window.page}
            numberSystems={numberSystems}
          />
          {total > 0 ? (
            <ListPager
              pathname={PATH}
              current={params}
              window={window}
              total={total}
              label="Payment pages"
            />
          ) : null}
        </div>
      )}
    </Page>
  );
}
