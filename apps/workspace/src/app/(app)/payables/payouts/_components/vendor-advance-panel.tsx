import { randomUUID } from 'node:crypto';

import type { VendorAdvanceDto } from '@bos/contracts';

import type { PayoutDetail } from '@/lib/api-payouts';
import { listVendorAdvances } from '@/lib/api-payouts';
import { listPaymentRequestItems } from '@/lib/api-payables';
import type { Session } from '@/lib/session';
import { getNumberSystems } from '@/lib/display-settings';

import { FactList, Panel } from '@/components/ui/panel';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { ApplyAdvanceForm } from './apply-advance-form';

export async function VendorAdvancePanel(props: {
  session: Session;
  payout: PayoutDetail;
  canApply: boolean;
}): Promise<React.JSX.Element> {
  const numberSystems = await getNumberSystems();
  const vendorId = props.payout.vendorId;
  if (vendorId === null)
    return (
      <Panel title="Advance">
        <p>The vendor for this advance could not be loaded.</p>
      </Panel>
    );
  let advance: VendorAdvanceDto | undefined;
  try {
    advance = (
      await listVendorAdvances(props.session, {
        vendorId,
        openOnly: 'false',
        limit: 100,
      })
    ).items.find((item) => item.payoutId === props.payout.id);
  } catch {
    advance = undefined;
  }
  if (advance === undefined)
    return (
      <Panel title="Advance">
        <p>The advance could not be loaded.</p>
      </Panel>
    );

  const money = (value: string) => poMoney(value, advance.currency, numberSystems);
  const facts = [
    { key: 'amount', label: 'Advance', value: money(advance.amount) },
    { key: 'outstanding', label: 'Still open', value: money(advance.outstanding) },
    { key: 'purchase-order', label: 'Purchase order', value: advance.purchaseOrderNumber ?? '-' },
  ];
  let bills: Awaited<ReturnType<typeof listPaymentRequestItems>> | null = null;
  if (props.canApply && advance.outstanding !== '0.00') {
    bills = await listPaymentRequestItems(props.session).catch(() => null);
    if (bills !== null) {
      bills = bills.filter(
        (item) => item.vendorPartyId === vendorId && item.currency === advance.currency,
      );
    }
  }
  return (
    <Panel title="Advance">
      <FactList facts={facts} />
      {advance.outstanding === '0.00' ? (
        <p>This advance is fully set against bills.</p>
      ) : props.canApply && bills === null ? (
        <p>The vendor&apos;s bills could not be loaded.</p>
      ) : props.canApply && bills?.length === 0 ? (
        <p>No approved bill of this vendor in {advance.currency} has an amount left to settle.</p>
      ) : props.canApply && bills !== null ? (
        <ApplyAdvanceForm
          key={`${advance.openItemId}:${advance.outstanding}`}
          advance={advance}
          bills={bills}
          idempotencyKey={randomUUID()}
        />
      ) : null}
    </Panel>
  );
}
