'use client';

import { RATE_LIMITS } from '@bos/contracts/constants';
import { useActionState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';

import { IDLE } from '../action-state';
import { FormStatus } from '../ui';
import { correctFxRateAction } from './actions';

export interface CorrectRateDialogProps {
  rate: { id: string; currency: string; rateDate: string; rateNpr: string };
  idempotencyKey: string;
}

export function CorrectRateDialog({ rate, idempotencyKey }: CorrectRateDialogProps) {
  const [state, formAction, pending] = useActionState(correctFxRateAction, IDLE);
  const formId = `correct-${rate.id}`;

  return (
    <Dialog
      trigger={
        <Button variant="secondary" size="small">
          Correct this rate
        </Button>
      }
      title={`Correct the ${rate.currency} rate of ${rate.rateDate}`}
      description={`Saved rate: ${rate.rateNpr} NPR. Another Finance person approves the correction. Documents already written keep the rate they were written with.`}
      footer={
        <Button type="submit" form={formId} disabled={pending}>
          Send for approval
        </Button>
      }
      locked={pending}
    >
      <form id={formId} noValidate action={formAction}>
        <input type="hidden" name="fxRateId" value={rate.id} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <Field label="Correct rate (NPR)" error={state.fieldErrors?.newRateNpr}>
          {(control) => (
            <DecimalInput
              {...control}
              name="newRateNpr"
              intDigits={RATE_LIMITS.intDigits}
              scale={RATE_LIMITS.scale}
              required
              defaultValue=""
              placeholder="135.5"
            />
          )}
        </Field>
        <Field label="Reason" error={state.fieldErrors?.reason}>
          {(control) => <Textarea {...control} name="reason" rows={3} maxLength={500} required />}
        </Field>
        <FormStatus state={state} pending={pending} />
      </form>
    </Dialog>
  );
}
