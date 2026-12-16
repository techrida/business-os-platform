'use client';

import type {
  PerformanceReviewPartDto,
  PerformanceTemplateSpec,
} from '@bos/contracts';
import { useActionState } from 'react';

import { reviewPartAction } from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { FactList, type Fact } from '@/components/ui/panel';

import styles from './review.module.css';

export interface ReviewPartFormProps {
  reviewId: string;
  kind: 'self' | 'manager' | 'pm_feedback' | 'addendum';
  spec: PerformanceTemplateSpec;
  part: PerformanceReviewPartDto | null;
  /** Manager part only: the stored rating, as the API sent it. */
  managerRating?: string | null;
  /** False draws the answers as text, with no field and no button. */
  editable: boolean;
}

type Answer = { rating: number | null; text: string | null };

function ratingText(
  scale: PerformanceTemplateSpec['ratingScale'],
  value: number | null,
): string {
  if (value === null) return '-';
  const label = scale.labels.find((item) => item.value === value)?.label;
  return label === undefined ? String(value) : `${value} · ${label}`;
}

export function ReviewPartForm(props: ReviewPartFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState(
    reviewPartAction,
    initialReviewFormState,
  );
  const sections = props.spec.sections.filter((section) =>
    (section.answeredBy as readonly string[]).includes(props.kind),
  );
  const answers = props.part?.answers ?? {};

  if (!props.editable) {
    return (
      <>
        {sections.map((section) => {
          const facts: Fact[] = section.questions.map((q) => {
            const answer = (answers[q.id] ?? null) as Answer | null;
            const value =
              answer === null
                ? '-'
                : q.kind === 'rating'
                  ? ratingText(props.spec.ratingScale, answer.rating)
                  : (answer.text ?? '-');
            return { key: q.id, label: q.label, value };
          });
          return (
            <div key={section.id}>
              <h3>{section.title}</h3>
              <FactList facts={facts} />
            </div>
          );
        })}
        {props.kind === 'manager' ? (
          <FactList
            facts={[
              {
                key: 'managerRating',
                label: 'Manager rating',
                value: props.managerRating ?? '-',
              },
            ]}
          />
        ) : null}
      </>
    );
  }

  const scale = props.spec.ratingScale;
  const values: number[] = [];
  for (let value = scale.min; value <= scale.max; value += 1) values.push(value);

  return (
    <form action={formAction}>
      <input type="hidden" name="reviewId" value={props.reviewId} />
      <input type="hidden" name="kind" value={props.kind} />
      <input type="hidden" name="expectedVersion" value={props.part?.version ?? ''} />
      <input type="hidden" name="projectId" value={props.part?.projectId ?? ''} />
      {sections.map((section) => (
        <div key={section.id}>
          <h3>{section.title}</h3>
          {section.questions.map((q) => {
            const answer = (answers[q.id] ?? null) as Answer | null;
            const name = `q.${q.id}`;
            return (
              <Field
                key={q.id}
                label={q.label}
                optional={!q.required}
                error={state.errors[name]}
              >
                {(control) =>
                  q.kind === 'rating' ? (
                    <Select {...control} name={name} defaultValue={String(answer?.rating ?? '')}>
                      <option value="">Not answered</option>
                      {values.map((value) => {
                        const label = scale.labels.find((item) => item.value === value)?.label;
                        return (
                          <option key={value} value={String(value)}>
                            {label === undefined ? String(value) : `${value} · ${label}`}
                          </option>
                        );
                      })}
                    </Select>
                  ) : (
                    <Textarea
                      {...control}
                      name={name}
                      defaultValue={answer?.text ?? ''}
                      maxLength={5000}
                      rows={4}
                    />
                  )
                }
              </Field>
            );
          })}
        </div>
      ))}
      {props.kind === 'manager' ? (
        <Field label="Manager rating" error={state.errors.managerRating}>
          {(control) => (
            <DecimalInput
              {...control}
              name="managerRating"
              intDigits={2}
              scale={2}
              defaultValue={props.managerRating ?? ''}
            />
          )}
        </Field>
      ) : null}
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.saved ? <Alert tone="success">{state.saved}</Alert> : null}
      <div className={styles.actions}>
        <Button type="submit" name="intent" value="save" variant="secondary" disabled={pending}>
          Save
        </Button>
        <Button type="submit" name="intent" value="submit" disabled={pending}>
          Submit
        </Button>
      </div>
    </form>
  );
}
