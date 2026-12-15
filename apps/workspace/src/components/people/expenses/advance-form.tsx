'use client';

import type { TravelAdvanceDto, TravelAdvanceInput } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { ADVANCES_NOT_SET_UP } from '@/components/people/labels/expenses-advances';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';

import { saveAdvanceDraftAction, submitAdvanceAction } from '@/app/(app)/expenses/advances/actions';
import styles from './expenses.module.css';

export interface AdvanceFormProps {
  advance: TravelAdvanceDto | null;
  costCenters: readonly { id: string; name: string }[];
  projects: readonly { id: string; name: string }[];
  today: string;
  settlementDays: number | null | undefined;
}

type Currency = 'NPR' | 'INR' | 'USD';
const CURRENCIES: readonly Currency[] = ['NPR', 'INR', 'USD'];

export function AdvanceForm({
  advance,
  costCenters,
  projects,
  today,
  settlementDays,
}: AdvanceFormProps): React.JSX.Element {
  const router = useRouter();
  const [id, setId] = useState<string | null>(advance?.id ?? null);
  const [version, setVersion] = useState<number | null>(advance?.version ?? null);
  const [purpose, setPurpose] = useState(advance?.purpose ?? '');
  const [destination, setDestination] = useState(advance?.destination ?? '');
  const [tripStart, setTripStart] = useState(advance?.tripStart ?? today);
  const [tripEnd, setTripEnd] = useState(advance?.tripEnd ?? today);
  const [currency, setCurrency] = useState<Currency>(advance?.currency ?? 'NPR');
  const [amount, setAmount] = useState(advance?.amount ?? '');
  const [costCenterId, setCostCenterId] = useState(
    advance?.costCenterId ?? costCenters[0]?.id ?? '',
  );
  const [projectId, setProjectId] = useState(advance?.projectId ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submitKey, setSubmitKey] = useState(() => crypto.randomUUID());

  if (advance === null && settlementDays === null)
    return <Alert tone="warning">{ADVANCES_NOT_SET_UP}</Alert>;

  const body: TravelAdvanceInput = {
    purpose,
    destination,
    tripStart,
    tripEnd,
    currency,
    amount,
    costCenterId,
    projectId: projectId || null,
  };

  async function save(replaceAfterCreate: boolean): Promise<TravelAdvanceDto | null> {
    const result = await saveAdvanceDraftAction({ id, expectedVersion: version, advance: body });
    if (!result.ok) {
      setMessage(result.message);
      return null;
    }
    setMessage(null);
    setId(result.advance.id);
    setVersion(result.advance.version);
    if (id === null && replaceAfterCreate)
      router.replace(`/expenses/advances/${result.advance.id}`);
    return result.advance;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      const saved = await save(false);
      if (!saved) return;
      const submitted = await submitAdvanceAction({
        id: saved.id,
        expectedVersion: saved.version,
        key: submitKey,
      });
      if (!submitted.ok) {
        setMessage(submitted.message);
        return;
      }
      setSubmitKey(crypto.randomUUID());
      router.replace(`/expenses/advances/${submitted.advance.id}`);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  async function onSaveDraft() {
    if (pending) return;
    setPending(true);
    try {
      await save(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate className={styles.line} onSubmit={(event) => void onSubmit(event)}>
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
      <Field label="Purpose">
        {(control) => (
          <Textarea
            {...control}
            required
            maxLength={500}
            rows={2}
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
          />
        )}
      </Field>
      <Field label="Destination">
        {(control) => (
          <Input
            {...control}
            required
            maxLength={200}
            value={destination}
            onChange={(event) => setDestination(event.target.value)}
          />
        )}
      </Field>
      <div className={styles.lineFields}>
        <Field label="Trip starts">
          {(control) => (
            <DatePicker
              {...control}
              name="tripStart"
              validation="aria"
              required
              value={tripStart}
              onChange={setTripStart}
            />
          )}
        </Field>
        <Field label="Trip ends">
          {(control) => (
            <DatePicker
              {...control}
              name="tripEnd"
              validation="aria"
              required
              value={tripEnd}
              onChange={setTripEnd}
            />
          )}
        </Field>
        <Field label="Currency">
          {(control) => (
            <Select
              {...control}
              value={currency}
              options={CURRENCIES.map((value) => ({ value, label: value }))}
              onChange={(event) => {
                if ((CURRENCIES as readonly string[]).includes(event.target.value))
                  setCurrency(event.target.value as Currency);
              }}
            />
          )}
        </Field>
        <Field label="Amount">
          {(control) => (
            <MoneyInput
              {...control}
              currency={currency}
              required
              value={amount}
              onValueChange={setAmount}
            />
          )}
        </Field>
        <Field label="Cost centre">
          {(control) => (
            <Select
              {...control}
              required
              value={costCenterId}
              options={[
                { value: '', label: 'Choose a cost centre' },
                ...costCenters.map((choice) => ({ value: choice.id, label: choice.name })),
              ]}
              onChange={(event) => setCostCenterId(event.target.value)}
            />
          )}
        </Field>
        <Field label="Project" optional>
          {(control) => (
            <Select
              {...control}
              value={projectId}
              options={[
                { value: '', label: 'No project' },
                ...projects.map((choice) => ({ value: choice.id, label: choice.name })),
              ]}
              onChange={(event) => setProjectId(event.target.value)}
            />
          )}
        </Field>
      </div>
      <div className={styles.formActions}>
        <Button
          type="button"
          variant="secondary"
          disabled={pending}
          onClick={() => void onSaveDraft()}
        >
          Save draft
        </Button>
        <Button type="submit" disabled={pending}>
          Submit
        </Button>
      </div>
      {settlementDays !== null && settlementDays !== undefined ? (
        <p
          className={styles.converted}
        >{`You will need to settle it within ${settlementDays} days after the trip.`}</p>
      ) : null}
    </form>
  );
}
