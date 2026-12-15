import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { transferFailure } from '../_lib/failure';
import { NO_MOVE_ACCESS, TRANSFERS_PATH } from '../_lib/model';
import { TransferForm } from '../_components/transfer-form';

export const metadata: Metadata = { title: 'New transfer · Business OS' };
export const dynamic = 'force-dynamic';

function todayInKathmandu(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

export default async function NewTransferPage() {
  const session = await requireStaffSession(`${TRANSFERS_PATH}/new`);
  const can = await getPermissionCheck(session);
  const frame = (children: React.ReactNode) => (
    <Page width="narrow">
      <Breadcrumb
        items={[{ label: 'Transfers', href: TRANSFERS_PATH }, { label: 'New transfer' }]}
      />
      <PageHeader title="New transfer" />
      {children}
    </Page>
  );

  if (!can('inventory.stock.move')) {
    return frame(<Alert tone="info" role="status" title={NO_MOVE_ACCESS} />);
  }

  const result = await listWarehouses(session, { status: ['active'] }).then(
    (warehouses) => ({ ok: true as const, warehouses }),
    (error: unknown) => ({ ok: false as const, message: transferFailure(error, 'load').message }),
  );
  if (!result.ok) {
    return frame(
      <Alert tone="error" role="alert">
        {result.message}
      </Alert>,
    );
  }

  const ordered = [...result.warehouses].sort(
    (left, right) => Number(right.isDefault) - Number(left.isDefault),
  );
  return frame(
    <TransferForm
      warehouses={ordered.map(({ id, code, name, isDefault }) => ({
        id,
        code,
        name,
        isDefault,
      }))}
      today={todayInKathmandu()}
      idempotencyKey={randomUUID()}
    />,
  );
}
