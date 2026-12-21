'use client';

import type { StockReturnView } from '@bos/contracts';
import { useState, type JSX } from 'react';

import { Button } from '@/components/ui/button';

import { dispatchVendorReturnAction } from '../vendor-actions';
import { CancelReturnDialog, DateActionDialog, useReturnAction } from './return-action-dialogs';
import { SettleDialog } from './settle-dialog';

export interface SettleOptions {
  credits: readonly { id: string; label: string }[] | null;
  receipts: readonly { id: string; label: string }[];
}

export interface VendorReturnActionsProps {
  view: StockReturnView;
  settleOptions?: SettleOptions | null;
}

export function VendorReturnActions({
  view,
  settleOptions,
}: VendorReturnActionsProps): JSX.Element {
  const { pending, run, reload } = useReturnAction();
  const [settleOpen, setSettleOpen] = useState(false);

  return (
    <>
      {view.can.dispatch ? (
        <DateActionDialog
          formId={`dispatch-vendor-return-${view.id}`}
          triggerLabel="Dispatch to vendor"
          title="Dispatch to the vendor"
          fieldName="dispatchedOn"
          fieldLabel="Dispatched on"
          description="The goods leave stock now. Finance is told the billed and unbilled value."
          submitLabel="Dispatch"
          pendingLabel="Dispatching…"
          pending={pending}
          run={run}
          reload={reload}
          onSubmit={(dispatchedOn, key) =>
            dispatchVendorReturnAction(view.id, view.version, dispatchedOn, key)
          }
        />
      ) : null}
      {view.can.settle ? (
        <>
          <Button variant="secondary" disabled={pending} onClick={() => setSettleOpen(true)}>
            Settle
          </Button>
          <SettleDialog
            returnId={view.id}
            version={view.version}
            options={settleOptions ?? { credits: null, receipts: [] }}
            open={settleOpen}
            onClose={() => setSettleOpen(false)}
          />
        </>
      ) : null}
      {view.can.cancel ? (
        <CancelReturnDialog
          returnId={view.id}
          version={view.version}
          formId={`cancel-vendor-return-${view.id}`}
          pending={pending}
          run={run}
          reload={reload}
        />
      ) : null}
    </>
  );
}
