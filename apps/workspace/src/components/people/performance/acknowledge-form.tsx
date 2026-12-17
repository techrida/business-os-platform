'use client';

import { useActionState } from 'react';

import { acknowledgeAction } from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Textarea } from '@/components/ui/field';

import styles from './review.module.css';

export function AcknowledgeForm({
  reviewId,
  reviewVersion,
}: {
  reviewId: string;
  reviewVersion: number;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(acknowledgeAction, initialReviewFormState);
  return (
    <form action={action} noValidate>
      <input type="hidden" name="reviewId" value={reviewId} />
      <input type="hidden" name="expectedVersion" value={reviewVersion} />
      <Field label="Comment">
        {(control) => <Textarea {...control} name="comment" maxLength={5000} rows={4} />}
      </Field>
      <label className={styles.tick}>
        <Checkbox name="disagrees" value="yes" /> I disagree with this review
      </label>
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      {state.saved ? (
        <Alert tone="success" role="status">
          {state.saved}
        </Alert>
      ) : null}
      <Button type="submit" disabled={pending}>
        Acknowledge
      </Button>
    </form>
  );
}
