'use client';

// Adds a project billing rate for one person, or for anyone on the project (P7 C22). Shaped as the cost-rates
// screen's Add rate dialog.
import { AddBillingRateBodySchema, type Currency } from '@bos/contracts';
import { useId, useState, useTransition, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { MemberPicker } from '@/components/ui/member-picker';
import { toast } from '@/components/ui/toast';
import { CURRENCY_NAME } from '@/lib/enabled-currencies';

import styles from '../../../../settings/cost-rates/cost-rates.module.css';
import { RateInput } from '../../../../settings/cost-rates/rate-input';
import { addBillingRateAction } from '../actions';

const CURRENCIES: readonly Currency[] = ['NPR', 'INR', 'USD'];

const text = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function AddRateDialog({
  projectId,
  people,
  currency: projectCurrency,
  today,
}: {
  projectId: string;
  people: readonly { id: string; name: string }[];
  currency: Currency;
  today: string;
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [currency, setCurrency] = useState<Currency>(projectCurrency);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [pending, startTransition] = useTransition();

  function changeOpen(next: boolean) {
    setOpen(next);
    setErrors({});
    setMessage('');
    if (next) {
      setUserId('');
      setCurrency(projectCurrency);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parsed = AddBillingRateBodySchema.safeParse({
      userId: userId || null,
      roleLabel: text(fields, 'roleLabel') || null,
      currency,
      hourlyRate: text(fields, 'hourlyRate'),
      effectiveFrom: text(fields, 'effectiveFrom'),
    });
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [
            String(issue.path[0]),
            issue.path[0] === 'hourlyRate' ? 'Enter a rate above zero.' : issue.message,
          ]),
        ),
      );
      return;
    }
    setErrors({});
    setMessage('');
    startTransition(async () => {
      const result = await addBillingRateAction(projectId, parsed.data);
      if (result.status === 'ok') {
        changeOpen(false);
        toast.success(result.message);
      } else setMessage(result.message);
    });
  }

  return (
    <Dialog
      trigger={<Button>Add rate</Button>}
      title="Add rate"
      open={open}
      onOpenChange={changeOpen}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={() => changeOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            Add rate
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={styles.form}>
        <div className={styles.formGrid}>
          <Field label="Person or role" error={errors.userId}>
            {(control) => (
              <MemberPicker
                labelledBy={control['aria-labelledby']}
                describedBy={control['aria-describedby']}
                name="userId"
                people={people}
                value={userId}
                onChange={setUserId}
                placeholder="Anyone on the project"
                invalid={errors.userId !== undefined}
                disabled={pending}
              />
            )}
          </Field>
          <Field label="Role" optional error={errors.roleLabel}>
            {(control) => <Input {...control} name="roleLabel" maxLength={120} />}
          </Field>
          <Field label="Currency" error={errors.currency}>
            {(control) => (
              <Select
                {...control}
                name="currency"
                value={currency}
                onChange={(event) => setCurrency(event.currentTarget.value as Currency)}
              >
                {CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {CURRENCY_NAME[code]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Hourly rate" error={errors.hourlyRate}>
            {(control) => (
              <RateInput control={control} name="hourlyRate" currency={currency} required />
            )}
          </Field>
          <Field label="From" error={errors.effectiveFrom}>
            {(control) => (
              <DatePicker {...control} name="effectiveFrom" required defaultValue={today} />
            )}
          </Field>
        </div>
        {message ? (
          <Alert tone="error" role="alert">
            {message}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
