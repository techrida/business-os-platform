'use client';

import { useRef, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

export interface IntegrationActionResult {
  status: string;
  message?: string;
}

const NETWORK_ERROR_DESCRIPTION = 'Check your connection and try again.';

/** Small secondary button that runs one server action in a transition and reports the outcome in a toast. */
export function AsyncActionButton({
  label,
  ariaLabel,
  errorTitle,
  action,
}: {
  label: string;
  ariaLabel: string;
  errorTitle: string;
  action: () => Promise<IntegrationActionResult>;
}) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="secondary"
      size="small"
      aria-label={ariaLabel}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        start(async () => {
          try {
            const result = await action();
            if (result.status === 'ok') toast.success(result.message);
            else toast.error(errorTitle, { description: result.message });
          } catch {
            toast.error(errorTitle, { description: NETWORK_ERROR_DESCRIPTION });
          }
        })
      }
    >
      {label}
    </Button>
  );
}

/**
 * Small secondary button guarded by a ConfirmDialog, holding one idempotency key across retries until
 * the action succeeds (or, when `resetKeyOnError` is true, when the server returns an error result).
 */
export function ConfirmedActionButton({
  label,
  ariaLabel,
  title,
  description,
  confirmLabel,
  errorTitle,
  destructive = false,
  resetKeyOnError = false,
  action,
}: {
  label: string;
  ariaLabel: string;
  title: string;
  description: string;
  confirmLabel: string;
  errorTitle: string;
  destructive?: boolean;
  resetKeyOnError?: boolean;
  action: (idempotencyKey: string) => Promise<IntegrationActionResult>;
}) {
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={ariaLabel}>
          {label}
        </Button>
      }
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      {...(destructive ? { destructive: true } : {})}
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        try {
          const result = await action(key.current);
          if (result.status === 'ok') {
            toast.success(result.message);
            key.current = null;
            return true;
          }
          toast.error(errorTitle, { description: result.message });
          if (resetKeyOnError) key.current = null;
        } catch {
          toast.error(errorTitle, { description: NETWORK_ERROR_DESCRIPTION });
        }
        return false;
      }}
    />
  );
}
