'use client';

import { useActionState } from 'react';

import { moderateAction } from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { FactList } from '@/components/ui/panel';

export function ModerationPanel({
  reviewId,
  reviewVersion,
  managerRating,
  finalRating,
  moderationNote,
  editable,
}: {
  reviewId: string;
  reviewVersion: number;
  managerRating: string | null;
  finalRating: string | null;
  moderationNote: string | null | undefined;
  editable: boolean;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(moderateAction, initialReviewFormState);
  if (!editable)
    return (
      <>
        <FactList
          facts={[
            { key: 'manager', label: 'Manager rating', value: managerRating ?? '-' },
            { key: 'final', label: 'Final rating', value: finalRating ?? '-' },
            ...(moderationNote !== undefined
              ? [
                  {
                    key: 'note',
                    label: 'Moderation note',
                    value: moderationNote ?? '-',
                    wide: true,
                  },
                ]
              : []),
          ]}
        />
        {state.saved ? (
          <Alert tone="success" role="status">
            {state.saved}
          </Alert>
        ) : null}
      </>
    );
  return (
    <form action={action} noValidate>
      <input type="hidden" name="reviewId" value={reviewId} />
      <input type="hidden" name="expectedVersion" value={reviewVersion} />
      <FactList
        facts={[{ key: 'manager', label: 'Manager rating', value: managerRating ?? '-' }]}
      />
      <Field label="Final rating" hint="Leave it as it is to keep the manager's rating.">
        {(control) => (
          <DecimalInput
            {...control}
            name="finalRating"
            intDigits={2}
            scale={2}
            defaultValue={managerRating ?? ''}
          />
        )}
      </Field>
      <Field label="Moderation note">
        {(control) => (
          <Textarea
            {...control}
            name="moderationNote"
            maxLength={5000}
            rows={4}
            defaultValue={moderationNote ?? ''}
          />
        )}
      </Field>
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
        Moderate
      </Button>
    </form>
  );
}
