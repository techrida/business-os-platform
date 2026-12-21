'use client';

import { useRouter } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export const newKey = () => globalThis.crypto.randomUUID();

export interface ActionProblemState {
  error?: string | undefined;
  reload?: boolean | undefined;
}

export function ActionProblem({
  state,
  onReload,
}: {
  state: ActionProblemState | null | undefined;
  onReload?: () => void;
}) {
  const router = useRouter();
  if (!state?.error) return null;
  return (
    <Alert tone="error" role="alert">
      {state.error}
      {state.reload ? (
        <Button type="button" variant="secondary" onClick={onReload ?? (() => router.refresh())}>
          Reload
        </Button>
      ) : null}
    </Alert>
  );
}
