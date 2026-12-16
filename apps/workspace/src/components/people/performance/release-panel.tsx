'use client';

import type { PerformanceReviewDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import {
  addendumAction,
  finaliseAction,
  releaseAction,
} from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { FactList } from '@/components/ui/panel';
import { when } from '@/lib/kernel-format';

import styles from './review.module.css';
import type { ModerationActions } from './moderation-actions';

export function ReleasePanel({
  review,
  actions,
}: {
  review: PerformanceReviewDto;
  actions: ModerationActions;
}): React.JSX.Element | null {
  const [releaseState, releaseForm, releasePending] = useActionState(
    releaseAction,
    initialReviewFormState,
  );
  const [finaliseState, finaliseForm, finalisePending] = useActionState(
    finaliseAction,
    initialReviewFormState,
  );
  const [addendumState, addendumForm, addendumPending] = useActionState(
    addendumAction,
    initialReviewFormState,
  );
  const [open, setOpen] = useState(false);

  const facts = [
    ...(review.releasedAt
      ? [{ key: 'released', label: 'Released on', value: when(review.releasedAt, 'date') }]
      : []),
    ...(review.acknowledgedAt
      ? [
          {
            key: 'acknowledged',
            label: 'Acknowledged on',
            value: when(review.acknowledgedAt, 'date'),
          },
          {
            key: 'disagrees',
            label: 'Employee disagrees',
            value: review.employeeDisagrees ? 'Yes' : 'No',
          },
          ...(review.acknowledgementComment
            ? [
                {
                  key: 'comment',
                  label: 'Comment',
                  value: review.acknowledgementComment,
                  wide: true,
                },
              ]
            : []),
        ]
      : []),
    ...(review.finalisedAt
      ? [
          { key: 'finalised', label: 'Finalised on', value: when(review.finalisedAt, 'date') },
          ...(review.contentSha256
            ? [
                {
                  key: 'fingerprint',
                  label: 'Content fingerprint (SHA-256)',
                  value: review.contentSha256,
                  wide: true,
                },
              ]
            : []),
        ]
      : []),
  ];
  if (!facts.length && !actions.release && !actions.finalise && !actions.addendum) return null;
  return (
    <>
      {facts.length ? <FactList facts={facts} /> : null}
      <div className={styles.actions}>
        {actions.release ? (
          <form action={releaseForm} noValidate>
            <input type="hidden" name="reviewId" value={review.id} />
            <input type="hidden" name="expectedVersion" value={review.version} />
            {releaseState.error ? (
              <Alert tone="error" role="alert">
                {releaseState.error}
              </Alert>
            ) : null}
            {releaseState.saved ? (
              <Alert tone="success" role="status">
                {releaseState.saved}
              </Alert>
            ) : null}
            <Button type="submit" disabled={releasePending}>
              Release
            </Button>
          </form>
        ) : null}
        {actions.finalise ? (
          <form action={finaliseForm} noValidate>
            <input type="hidden" name="reviewId" value={review.id} />
            <input type="hidden" name="expectedVersion" value={review.version} />
            <Field label="Reason">
              {(control) => (
                <Textarea
                  {...control}
                  name="reason"
                  maxLength={2000}
                  rows={3}
                  required={actions.finaliseNeedsReason}
                />
              )}
            </Field>
            {finaliseState.error ? (
              <Alert tone="error" role="alert">
                {finaliseState.error}
              </Alert>
            ) : null}
            {finaliseState.saved ? (
              <Alert tone="success" role="status">
                {finaliseState.saved}
              </Alert>
            ) : null}
            <Button type="submit" disabled={finalisePending}>
              Finalise
            </Button>
          </form>
        ) : null}
        {actions.addendum ? (
          <Dialog
            open={open}
            onOpenChange={setOpen}
            trigger={<Button variant="secondary">Add addendum</Button>}
            title="Add addendum"
            footer={
              <>
                <Button variant="secondary" type="button" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" form="addendum-form" disabled={addendumPending}>
                  Add addendum
                </Button>
              </>
            }
          >
            <form id="addendum-form" action={addendumForm} noValidate>
              <input type="hidden" name="reviewId" value={review.id} />
              <Field label="Note">
                {(control) => (
                  <Textarea {...control} name="note" maxLength={2000} rows={4} required />
                )}
              </Field>
              {addendumState.error ? (
                <Alert tone="error" role="alert">
                  {addendumState.error}
                </Alert>
              ) : null}
              {addendumState.saved ? (
                <Alert tone="success" role="status">
                  {addendumState.saved}
                </Alert>
              ) : null}
            </form>
          </Dialog>
        ) : null}
      </div>
    </>
  );
}
