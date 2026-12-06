'use client';

import Link from 'next/link';
import { useActionState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { makePrimaryContactAction } from '../actions';
import { panelStart, type PanelState } from '../_lib/state';

export interface MakePrimaryFormProps {
  vendorId: string;
  contactId: string;
  contactName: string;
  version: number;
  idempotencyKey: string;
}

/** The `Make primary` button of one contact on the vendor page; sends the version the row was drawn at. */
export function MakePrimaryForm({
  vendorId,
  contactId,
  contactName,
  version,
  idempotencyKey,
}: MakePrimaryFormProps): JSX.Element {
  const [state, action, pending] = useActionState<PanelState, FormData>(
    makePrimaryContactAction,
    panelStart(idempotencyKey),
  );
  return (
    <form action={action} noValidate>
      <input type="hidden" name="vendorId" value={vendorId} />
      <input type="hidden" name="contactId" value={contactId} />
      <input type="hidden" name="expectedVersion" value={String(version)} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Button
        type="submit"
        variant="secondary"
        size="small"
        disabled={pending}
        aria-label={`Make ${contactName} the primary contact`}
      >
        Make primary
      </Button>
      {state.error !== undefined ? (
        <Alert tone="error">
          {state.error}
          {state.reload ? (
            <>
              {' '}
              <Link href={`/vendors/${encodeURIComponent(vendorId)}`}>Reload</Link>
            </>
          ) : null}
        </Alert>
      ) : null}
    </form>
  );
}
