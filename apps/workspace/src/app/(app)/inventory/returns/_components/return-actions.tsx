'use client';

import type { StockReturnView } from '@bos/contracts';
import { useState, type JSX } from 'react';

import { ActionProblem } from '@/components/supply/action-problem';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';

import { authoriseReturnAction, receiveReturnAction, type ReturnActionState } from '../actions';
import { CancelReturnDialog, DateActionDialog, useReturnAction } from './return-action-dialogs';
import { VendorReturnActions, type SettleOptions } from './vendor-return-actions';

export function ReturnActions({
  view,
  settleOptions,
}: {
  view: StockReturnView;
  settleOptions?: SettleOptions | null;
}): JSX.Element {
  if (view.kind === 'vendor') {
    return <VendorReturnActions view={view} settleOptions={settleOptions ?? null} />;
  }
  return <CustomerReturnActions view={view} />;
}

function CustomerReturnActions({ view }: { view: StockReturnView }): JSX.Element {
  const { pending, run, reload } = useReturnAction();
  const [authoriseProblem, setAuthoriseProblem] = useState<ReturnActionState | null>(null);

  return (
    <>
      {view.can.authorise ? (
        <ConfirmDialog
          trigger={<Button disabled={pending}>Authorise</Button>}
          title="Authorise this return?"
          description="An RMA number is issued and the customer may send the goods back."
          confirmLabel="Authorise"
          onConfirm={() =>
            run((key) => authoriseReturnAction(view.id, view.version, key), setAuthoriseProblem)
          }
        >
          <ActionProblem state={authoriseProblem} onReload={reload} />
        </ConfirmDialog>
      ) : null}
      {view.can.receive ? (
        <DateActionDialog
          formId={`receive-return-${view.id}`}
          triggerLabel="Receive"
          title="Receive the returned goods"
          fieldName="receivedOn"
          fieldLabel="Received on"
          description="The goods go to the Quarantine location until you decide each line."
          submitLabel="Receive"
          pendingLabel="Receiving…"
          pending={pending}
          run={run}
          reload={reload}
          onSubmit={(receivedOn, key) =>
            receiveReturnAction(view.id, view.version, receivedOn, key)
          }
        />
      ) : null}
      {view.can.cancel ? (
        <CancelReturnDialog
          returnId={view.id}
          version={view.version}
          formId={`cancel-return-${view.id}`}
          pending={pending}
          run={run}
          reload={reload}
        />
      ) : null}
    </>
  );
}
