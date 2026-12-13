import { randomUUID } from 'node:crypto';
import { Dec } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getDeliveryPlan } from '@/lib/api-deliveries';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { RawParams } from '@/lib/list-params';

import { NO_PREPARE_ACCESS } from '../_lib/model';
import { deliveryFailure } from '../_lib/failure';
import { DeliveryOrderForm } from '../_components/delivery-order-form';

export const metadata: Metadata = { title: 'New delivery order · Business OS' };
export const dynamic = 'force-dynamic';

function Chooser({ message }: { message?: string }) {
  return (
    <>
      {message ? (
        <Alert tone="warning" role="status" title="No sales order has that number." />
      ) : null}
      <form method="get" action="/inventory/deliveries/new" noValidate>
        <Field
          label="Sales order"
          hint="The number of a confirmed sales order, for example SO-2082-83-0001."
        >
          {(control) => <Input {...control} name="salesOrderNumber" required />}
        </Field>
        <Button type="submit">Continue</Button>
      </form>
    </>
  );
}

export default async function NewDeliveryOrderPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const params = await searchParams;
  const salesOrderId = typeof params.salesOrderId === 'string' ? params.salesOrderId : '';
  const salesOrderNumber =
    typeof params.salesOrderNumber === 'string' ? params.salesOrderNumber.trim() : '';
  const session = await requireStaffSession('/inventory/deliveries/new');
  const can = await getPermissionCheck(session);

  const shell = (children: ReactNode) => (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Delivery orders', href: '/inventory/deliveries' },
          { label: 'New delivery order' },
        ]}
      />
      <PageHeader title="New delivery order" />
      {children}
    </Page>
  );
  if (!can('inventory.delivery.prepare')) {
    return shell(<Alert tone="info" role="status" title={NO_PREPARE_ACCESS} />);
  }
  if (salesOrderId !== '' && !isGuid(salesOrderId)) notFound();
  if (!salesOrderId && !salesOrderNumber) return shell(<Chooser />);

  let plan;
  try {
    plan = await getDeliveryPlan(session, salesOrderId ? { salesOrderId } : { salesOrderNumber });
  } catch (error) {
    const failure = deliveryFailure(error, 'plan');
    if (failure.status === 404) return shell(<Chooser message="not-found" />);
    return shell(
      <Alert tone="error" role="alert">
        {failure.message}
      </Alert>,
    );
  }
  if (plan.salesOrderStatus !== 'confirmed') {
    return shell(
      <Alert tone="warning" role="status" title="Only a confirmed sales order can be delivered.">
        <Link href={`/sales-orders/${plan.salesOrderId}`}>Open the sales order</Link>
      </Alert>,
    );
  }
  const lines = plan.lines.filter(
    (line) => line.supplyKind !== 'service' && new Dec(line.remainingQuantity).gt(0),
  );
  if (lines.length === 0) {
    return shell(
      <EmptyState title="Every line of this order is already planned">
        <Link href={`/sales-orders/${plan.salesOrderId}`}>Open the sales order</Link>
      </EmptyState>,
    );
  }
  let warehouses;
  let loadError: string | undefined;
  try {
    warehouses = await listWarehouses(session, { status: ['active'] });
  } catch (error) {
    loadError = deliveryFailure(error, 'load').message;
  }
  if (loadError !== undefined || warehouses === undefined) {
    return shell(
      <Alert tone="error" role="alert">
        {loadError}
      </Alert>,
    );
  }
  const orderedWarehouses = [...warehouses].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault),
  );
  return shell(
    <DeliveryOrderForm
      plan={plan}
      lines={lines}
      warehouses={orderedWarehouses.map(({ id, code, name, isDefault }) => ({
        id,
        code,
        name,
        isDefault,
      }))}
      idempotencyKey={randomUUID()}
    />,
  );
}
