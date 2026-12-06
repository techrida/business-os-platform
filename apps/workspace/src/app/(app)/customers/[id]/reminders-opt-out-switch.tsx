'use client';

import { useActionState, useEffect, useState } from 'react';

import { setRemindersOptOutAction } from '@/components/p2/customers/actions';
import type { OptOutState } from '@/components/p2/customers/form-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

// The add-contact form's stacked layout and tick row, so the opt-out stacks the same way on a phone.
import styles from '@/components/p2/customers/customer-form.module.css';

/**
 * Stops or restarts automatic payment reminders for this customer (C31), with the reason they stop. Shown to people
 * the API lets change it (Finance grants). The ledger calls it a switch; the workspace has no switch control, so it is
 * a tick-box.
 */
export function RemindersOptOutSwitch(props: OptOutProps) {
  // The draft and the version it edits go together: a newer saved version (another editor, then a page refresh)
  // starts the form again from what was saved, so an old draft is never sent with the new version.
  return <OptOutForm key={props.customerVersion} {...props} />;
}

type OptOutProps = {
  customerId: string;
  customerVersion: number;
  optOut: boolean;
  reason: string | null;
};

function OptOutForm({ customerId, customerVersion, optOut, reason }: OptOutProps) {
  const [state, formAction, pending] = useActionState<OptOutState, FormData>(
    setRemindersOptOutAction,
    {},
  );
  const [ticked, setTicked] = useState(optOut);

  useEffect(() => {
    if (state.saved) toast.success(state.saved);
  }, [state]);

  return (
    <form action={formAction} noValidate className={styles.contactForm}>
      <input type="hidden" name="customerId" value={customerId} />
      <input type="hidden" name="expectedVersion" value={customerVersion} />
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <label className={styles.check}>
        <Checkbox name="optOut" checked={ticked} onCheckedChange={setTicked} />
        Do not send automatic reminders
      </label>
      {ticked ? (
        <Field label="Reason" error={state.errors?.reason}>
          {(control) => (
            <Textarea
              name="reason"
              maxLength={500}
              rows={2}
              defaultValue={reason ?? ''}
              {...control}
            />
          )}
        </Field>
      ) : null}
      <div>
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </div>
    </form>
  );
}
