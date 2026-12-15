'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { repostJournalAction } from './actions';

export function RepostButton({ id, revision }: { id: string; revision: number }) {
  const [state, action, pending] = useActionState(repostJournalAction, null);
  return (
    <form noValidate action={action} style={{ display: 'grid', gap: 8, maxWidth: 520 }}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="expectedVersion" value={revision} />
      <label htmlFor="repost-reason">Reason for repost</label>
      <textarea id="repost-reason" name="reason" required minLength={1} maxLength={500} />
      {state?.error ? <p role="alert">{state.error}</p> : null}
      <Button type="submit" disabled={pending}>
        {pending ? 'Reposting…' : 'Repost journal'}
      </Button>
    </form>
  );
}
