import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getStockAdjustment } from '@/lib/api-stock-adjustments';
import { listExpenseAccounts } from '@/lib/api-company-accounts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { AdjustmentForm } from '../_components/adjustment-form';
import { adjustmentFailure, NO_ADJUSTMENT_WRITE } from '../_lib/failure';
import { ADJUSTMENTS_PATH } from '../_lib/model';

export const metadata: Metadata = { title: 'New adjustment · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewAdjustmentPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string | string[] }>;
}) {
  const params = await searchParams;
  const editId = typeof params.edit === 'string' && isGuid(params.edit) ? params.edit : undefined;
  const path = editId === undefined ? `${ADJUSTMENTS_PATH}/new` : `${ADJUSTMENTS_PATH}/${editId}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  const heading = editId === undefined ? 'New adjustment' : 'Edit adjustment';
  const frame = (children: React.ReactNode) => (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Adjustments', href: ADJUSTMENTS_PATH },
          ...(editId === undefined
            ? [{ label: heading }]
            : [{ label: 'Adjustment', href: `${ADJUSTMENTS_PATH}/${editId}` }, { label: heading }]),
        ]}
      />
      <PageHeader title={heading} />
      {children}
    </Page>
  );

  if (!can('inventory.adjustment.request')) {
    return frame(<Alert tone="info" role="status" title={NO_ADJUSTMENT_WRITE} />);
  }

  let expenseAccounts: { id: string; code: string; name: string }[];
  let initial: Awaited<ReturnType<typeof getStockAdjustment>> | undefined;
  let notEditable = false;
  try {
    const accounts = await listExpenseAccounts(session);
    expenseAccounts = accounts
      .filter((account) => account.status === 'active')
      .map(({ id, code, name }) => ({ id, code, name }));
    if (editId !== undefined) {
      const view = await getStockAdjustment(session, editId);
      if (!view.can.edit) notEditable = true;
      else initial = view;
    }
  } catch (error) {
    return frame(
      <Alert tone="error" role="alert">
        {adjustmentFailure(error)}
      </Alert>,
    );
  }

  if (notEditable) {
    return frame(
      <Alert tone="info" role="status" title="Only a draft adjustment can be changed." />,
    );
  }

  return frame(
    <AdjustmentForm
      expenseAccounts={expenseAccounts}
      initial={initial}
      idempotencyKey={randomUUID()}
    />,
  );
}
