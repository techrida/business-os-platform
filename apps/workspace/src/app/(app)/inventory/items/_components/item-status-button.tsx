'use client';

import type { CatalogItemView } from '@bos/contracts';
import { useRef, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

import { setItemStatusAction } from '../actions';
import { RETIRE_ITEM_TEXT } from '../copy';

/**
 * The Idempotency-Key for one status button: made on the first press, kept across failed tries so a double click
 * changes the item once, and renewed after a change succeeds.
 */
function useStatusKey() {
  const held = useRef<string | null>(null);
  return {
    current: () => (held.current ??= crypto.randomUUID()),
    renew: () => {
      held.current = null;
    },
  };
}

/** Retire asks first and says what keeps working; Restore is one press. Nothing is deleted. */
export function ItemStatusButton({
  item,
}: {
  item: Pick<CatalogItemView, 'id' | 'code' | 'name' | 'status' | 'version'>;
}) {
  const key = useStatusKey();
  const [pending, startTransition] = useTransition();
  if (item.status === 'active') {
    return (
      <ConfirmDialog
        trigger={
          <Button type="button" variant="secondary">
            Retire
          </Button>
        }
        title={`Retire ${item.code} ${item.name}?`}
        description={RETIRE_ITEM_TEXT}
        confirmLabel="Retire item"
        onConfirm={async () => {
          const result = await setItemStatusAction(item.id, 'retire', item.version, key.current());
          if (result.status === 'error') {
            toast.error(result.message);
            return false;
          }
          key.renew();
          toast.success(result.message);
          return true;
        }}
      />
    );
  }
  return (
    <Button
      type="button"
      variant="secondary"
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        startTransition(async () => {
          const result = await setItemStatusAction(item.id, 'restore', item.version, key.current());
          if (result.status === 'error') toast.error(result.message);
          else {
            key.renew();
            toast.success(result.message);
          }
        })
      }
    >
      Restore
    </Button>
  );
}
