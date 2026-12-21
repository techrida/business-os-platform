'use client';

import type {
  PerformanceGoalDto,
  PerformanceGoalInput,
  PerformanceGoalStatus,
} from '@bos/contracts';
import { useActionState, useState } from 'react';

import { saveGoalsAction } from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { GOAL_STATUS_LABELS } from '@/components/people/labels/performance';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { Table, Td, Th } from '@/components/ui/table';

import styles from './review.module.css';

export interface GoalsEditorProps {
  reviewId: string;
  reviewVersion: number;
  goals: readonly PerformanceGoalDto[];
  role: 'employee' | 'manager' | null;
  ratingScale: { min: number; max: number };
}

interface GoalRow {
  id?: string;
  title: string;
  measure: string;
  target: string;
  weight: string;
  status: PerformanceGoalStatus;
  selfScore: string;
  managerScore: string;
}

const GOAL_STATUSES: readonly PerformanceGoalStatus[] = ['proposed', 'agreed', 'dropped'];

function rowOf(goal: PerformanceGoalDto): GoalRow {
  return {
    id: goal.id,
    title: goal.title,
    measure: goal.measure ?? '',
    target: goal.target ?? '',
    weight: goal.weight ?? '',
    status: goal.status,
    selfScore: goal.selfScore ?? '',
    managerScore:
      'managerScore' in goal && goal.managerScore !== null && goal.managerScore !== undefined
        ? goal.managerScore
        : '',
  };
}

function emptyRow(): GoalRow {
  return {
    title: '',
    measure: '',
    target: '',
    weight: '',
    status: 'proposed',
    selfScore: '',
    managerScore: '',
  };
}

function inputOf(row: GoalRow): PerformanceGoalInput {
  return {
    ...(row.id !== undefined ? { id: row.id } : {}),
    title: row.title,
    measure: row.measure.trim() === '' ? null : row.measure,
    target: row.target.trim() === '' ? null : row.target,
    weight: row.weight.trim() === '' ? null : Number(row.weight),
    status: row.status,
    selfScore: row.selfScore.trim() === '' ? null : Number(row.selfScore),
    managerScore: row.managerScore.trim() === '' ? null : Number(row.managerScore),
  };
}

export function GoalsEditor(props: GoalsEditorProps): React.JSX.Element {
  const [rows, setRows] = useState<GoalRow[]>(() => props.goals.map(rowOf));
  const [syncedVersion, setSyncedVersion] = useState(props.reviewVersion);
  if (syncedVersion !== props.reviewVersion) {
    setSyncedVersion(props.reviewVersion);
    setRows(props.goals.map(rowOf));
  }
  const [state, formAction, pending] = useActionState(saveGoalsAction, initialReviewFormState);

  if (props.role === null) {
    if (props.goals.length === 0) return <p>No goals yet.</p>;
    const showManagerScore = props.goals.some((goal) => 'managerScore' in goal);
    return (
      <Table caption="Goals">
        <thead>
          <tr>
            <Th>Goal</Th>
            <Th>Measure</Th>
            <Th>Target</Th>
            <Th>Weight</Th>
            <Th>Status</Th>
            <Th>Self score</Th>
            {showManagerScore ? <Th>Manager score</Th> : null}
          </tr>
        </thead>
        <tbody>
          {props.goals.map((goal) => (
            <tr key={goal.id}>
              <Td>{goal.title}</Td>
              <Td>{goal.measure ?? '-'}</Td>
              <Td>{goal.target ?? '-'}</Td>
              <Td>{goal.weight ?? '-'}</Td>
              <Td>{GOAL_STATUS_LABELS[goal.status]}</Td>
              <Td>{goal.selfScore ?? '-'}</Td>
              {showManagerScore ? (
                <Td>
                  {'managerScore' in goal &&
                  goal.managerScore !== null &&
                  goal.managerScore !== undefined
                    ? goal.managerScore
                    : '-'}
                </Td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }

  const role = props.role;
  const update = (index: number, key: keyof GoalRow, value: string) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  };
  const remove = (index: number) => {
    setRows((current) => current.filter((_, i) => i !== index));
  };
  const add = () => {
    setRows((current) => [...current, emptyRow()]);
  };

  return (
    <form noValidate action={formAction}>
      <input type="hidden" name="reviewId" value={props.reviewId} />
      <input type="hidden" name="expectedVersion" value={String(props.reviewVersion)} />
      <input type="hidden" name="goals" value={JSON.stringify(rows.map(inputOf))} />
      {rows.map((row, index) => (
        <div key={row.id ?? `new-${index}`} className={styles.goalCard}>
          <Field label="Goal">
            {(control) => (
              <Input
                {...control}
                value={row.title}
                onChange={(event) => update(index, 'title', event.target.value)}
                required
              />
            )}
          </Field>
          <Field label="Measure">
            {(control) => (
              <Input
                {...control}
                value={row.measure}
                onChange={(event) => update(index, 'measure', event.target.value)}
              />
            )}
          </Field>
          <Field label="Target">
            {(control) => (
              <Input
                {...control}
                value={row.target}
                onChange={(event) => update(index, 'target', event.target.value)}
              />
            )}
          </Field>
          <Field label="Weight (%)">
            {(control) => (
              <DecimalInput
                {...control}
                intDigits={3}
                scale={2}
                value={row.weight}
                onValueChange={(plain) => update(index, 'weight', plain)}
              />
            )}
          </Field>
          {role === 'manager' ? (
            <>
              <Field label="Status">
                {(control) => (
                  <Select
                    {...control}
                    value={row.status}
                    onChange={(event) => update(index, 'status', event.target.value)}
                  >
                    {GOAL_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {GOAL_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Manager score">
                {(control) => (
                  <DecimalInput
                    {...control}
                    intDigits={2}
                    scale={2}
                    value={row.managerScore}
                    onValueChange={(plain) => update(index, 'managerScore', plain)}
                  />
                )}
              </Field>
            </>
          ) : (
            <>
              <Badge>{GOAL_STATUS_LABELS[row.status]}</Badge>
              <Field label="Self score">
                {(control) => (
                  <DecimalInput
                    {...control}
                    intDigits={2}
                    scale={2}
                    value={row.selfScore}
                    onValueChange={(plain) => update(index, 'selfScore', plain)}
                  />
                )}
              </Field>
            </>
          )}
          {role === 'manager' || row.status === 'proposed' ? (
            <Button variant="tertiary" size="small" onClick={() => remove(index)}>
              Remove
            </Button>
          ) : null}
        </div>
      ))}
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.saved ? <Alert tone="success">{state.saved}</Alert> : null}
      <div className={styles.actions}>
        {rows.length < 30 ? (
          <Button variant="secondary" onClick={add}>
            Add goal
          </Button>
        ) : null}
        <Button type="submit" disabled={pending}>
          Save goals
        </Button>
      </div>
    </form>
  );
}
