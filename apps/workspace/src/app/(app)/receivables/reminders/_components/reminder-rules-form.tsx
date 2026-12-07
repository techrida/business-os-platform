'use client';

import { type ReminderRules } from '@bos/contracts';
import Link from 'next/link';
import { useActionState, useEffect, useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { saveReminderRulesAction } from '../actions';
import styles from './reminders.module.css';

interface EditableStep {
  id: number;
  offsetDays: string;
  createTask: boolean;
}

const dayNumber = (value: string) => (value.trim() === '' ? NaN : Number(value));
function stepError(steps: readonly EditableStep[], index: number): string | undefined {
  const days = dayNumber(steps[index]!.offsetDays);
  if (!Number.isInteger(days) || days < -60 || days > 365)
    return 'Use a whole number from -60 to 365.';
  if (steps.slice(0, index).some((s) => dayNumber(s.offsetDays) === days))
    return 'Each step needs its own day.';
  return undefined;
}
const hours = Array.from({ length: 24 }, (_, i) => ({
  value: String(i),
  label: `${String(i).padStart(2, '0')}:00`,
}));

export function ReminderRulesForm({
  rules,
  version,
}: {
  rules: ReminderRules;
  version: number | null;
}) {
  const [steps, setSteps] = useState<EditableStep[]>(() =>
    rules.steps.map((s, id) => ({ ...s, id, offsetDays: String(s.offsetDays) })),
  );
  const nextId = useRef(steps.length);
  const [sendHour, setSendHour] = useState(rules.sendHour);
  const [skipSaturday, setSkipSaturday] = useState(rules.skipSaturday);
  const [state, action, pending] = useActionState(saveReminderRulesAction, {});
  useEffect(() => {
    if (state.done) toast.success(state.message ?? 'Saved.');
  }, [state]);
  const update = (id: number, fields: Partial<EditableStep>) =>
    setSteps((rows) => rows.map((r) => (r.id === id ? { ...r, ...fields } : r)));
  const add = () => {
    const id = nextId.current++;
    setSteps((rows) => {
      if (rows.length >= 8) return rows;
      const valid = rows.map((r) => dayNumber(r.offsetDays)).filter(Number.isFinite);
      return [
        ...rows,
        { id, offsetDays: String(Math.min(365, Math.max(-60, ...valid) + 1)), createTask: false },
      ];
    });
  };
  const value = {
    steps: steps.map((s) => ({ offsetDays: dayNumber(s.offsetDays), createTask: s.createTask })),
    sendHour,
    skipSaturday,
  };
  return (
    <Panel title="Reminder rules">
      <form action={action} noValidate className={styles.form}>
        <input type="hidden" name="rules" value={JSON.stringify(value)} />
        <input type="hidden" name="version" value={version ?? ''} />
        <fieldset className={styles.steps}>
          <legend>Steps</legend>
          {steps.map((s, index) => (
            <div key={s.id} className={styles.stepRow}>
              <Field
                label="Days from the due date"
                hint="Use a minus sign for days before the due date, for example -3."
                error={stepError(steps, index)}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    step="1"
                    min="-60"
                    max="365"
                    value={s.offsetDays}
                    onChange={(e) => update(s.id, { offsetDays: e.target.value })}
                  />
                )}
              </Field>
              <label className={styles.check}>
                <Checkbox
                  checked={s.createTask}
                  onCheckedChange={(checked) => update(s.id, { createTask: checked })}
                />
                Create a task
              </label>
              <Button
                variant="ghost"
                disabled={steps.length === 1}
                onClick={() => setSteps((rows) => rows.filter((r) => r.id !== s.id))}
              >
                Remove
              </Button>
            </div>
          ))}
          <div>
            <Button variant="secondary" disabled={steps.length >= 8} onClick={add}>
              Add step
            </Button>
          </div>
        </fieldset>
        <Field
          label="Send hour"
          hint="Reminder emails go out at or after this hour, Kathmandu time."
        >
          {(control) => (
            <Select
              {...control}
              name="sendHour"
              options={hours}
              value={String(sendHour)}
              onChange={(e) => setSendHour(Number(e.target.value))}
            />
          )}
        </Field>
        <label className={styles.check}>
          <Checkbox checked={skipSaturday} onCheckedChange={setSkipSaturday} />
          Skip Saturday
        </label>
        {state.error ? (
          <Alert
            tone="error"
            role="alert"
            title={state.error}
            actions={state.reload ? <Link href="/receivables/reminders">Reload</Link> : null}
          />
        ) : null}
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
