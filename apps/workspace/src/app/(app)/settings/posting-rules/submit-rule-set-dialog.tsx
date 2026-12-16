'use client';

import { useState } from 'react';

import type { PostingRuleSetDto } from '@bos/contracts';

import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';

import { submitRuleSetAction } from './actions';
import { initialRulesFormState } from './_lib/state';

export interface SubmitRuleSetDialogProps {
  set: PostingRuleSetDto;
  today: string;
}

export function SubmitRuleSetDialog({ set, today }: SubmitRuleSetDialogProps) {
  const [initialKey] = useState(() => crypto.randomUUID());
  return (
    <TransactionFormDialog
      trigger="Submit for approval"
      primary
      title={`Submit set ${set.version}`}
      description="While the books are in setup the rules take effect at once. Otherwise another Finance person approves them in the Inbox first."
      submit="Submit"
      successMessage="Rules submitted"
      initial={initialRulesFormState(initialKey)}
      action={submitRuleSetAction}
      reloadHref={`/settings/posting-rules?set=${set.id}`}
      focusHeadingOnDone
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={set.id} />
          <input type="hidden" name="expectedVersion" value={set.rowVersion} />
          <Field label="Starts on" error={state.errors?.effectiveFrom}>
            {(control) => (
              <DatePicker
                {...control}
                name="effectiveFrom"
                defaultValue={today}
                required
                validation="aria"
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
