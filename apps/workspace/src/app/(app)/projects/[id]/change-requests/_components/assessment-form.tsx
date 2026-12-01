'use client';

import {
  ChangeRequestAssessmentSchema,
  CURRENCIES,
  DecimalString,
  requiresSignedAddendum,
  type Currency,
} from '@bos/contracts';
import { groupDigits } from '@bos/locale';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Field, Input, Textarea, type FieldControlProps } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import type { VisibleChangeRequest } from '../types';
import { writeChangeRequest } from '../actions';
import styles from './change-requests.module.css';

export type QuotationOption = { id: string; label: string };

function SignedAmount({
  control,
  currency,
  value,
  onChange,
  readOnly = false,
}: {
  control: FieldControlProps;
  currency: Currency;
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const systems = useNumberSystems();
  const [whole = '', fraction] = value.replace(/^-/, '').split('.');
  const formatted =
    (value.startsWith('-') ? '-' : '') +
    (whole ? groupDigits(whole, systems[currency]) : '') +
    (fraction === undefined ? '' : '.' + fraction);
  return (
    <Input
      {...control}
      inputMode="decimal"
      value={formatted}
      readOnly={readOnly}
      placeholder="e.g. -150,000"
      onChange={(event) => {
        const plain = event.target.value.replaceAll(',', '');
        if (/^-?\d{0,16}(\.\d{0,2})?$/.test(plain)) onChange(plain);
      }}
    />
  );
}

export function AssessmentForm({
  request,
  canReadCost,
  canReadBudget,
  quotations = [],
}: {
  request: VisibleChangeRequest;
  canReadCost: boolean;
  canReadBudget: boolean;
  quotations?: QuotationOption[];
}) {
  const router = useRouter();
  const [scope, setScope] = useState(request.scopeImpact ?? '');
  const [effort, setEffort] = useState(request.effortHours ?? '');
  const [timeline, setTimeline] = useState(request.timelineImpactDays?.toString() ?? '');
  const [budget, setBudget] = useState(canReadBudget ? (request.budgetImpact ?? '') : '');
  const [pricing, setPricing] = useState(request.pricing ?? '');
  const [currency, setCurrency] = useState(request.currency ?? '');
  const [amount, setAmount] = useState(request.amount ?? '');
  const [equivalent, setEquivalent] = useState(request.nprEquivalent ?? '');
  const [cost, setCost] = useState(request.internalCostImpactNpr ?? '');
  const [margin, setMargin] = useState(request.marginImpactPct ?? '');
  const storedQuotation = request.revisedQuotationId ?? '';
  const [quotation, setQuotation] = useState(storedQuotation);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const priced = pricing === 'priced';
  const npr = currency === 'NPR' ? amount : equivalent;
  const missing: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    scopeImpact: scope,
    effortHours: effort,
    timelineImpactDays: timeline,
    budgetImpact: budget,
    pricing,
    ...(priced ? { currency, amount, nprEquivalent: npr } : {}),
    ...(canReadCost ? { internalCostImpactNpr: cost, marginImpactPct: margin } : {}),
  }))
    if (!value.trim()) missing[key] = 'Required.';
  const parsed = ChangeRequestAssessmentSchema.safeParse({
    expectedVersion: request.version,
    scopeImpact: scope,
    effortHours: effort,
    timelineImpactDays: timeline === '' ? NaN : Number(timeline),
    budgetImpact: budget,
    pricing,
    currency: priced && currency ? currency : null,
    amount: priced && amount ? amount : null,
    nprEquivalent: priced && npr ? npr : null,
    ...(canReadCost
      ? { internalCostImpactNpr: cost || null, marginImpactPct: margin || null }
      : {}),
    ...(quotation !== storedQuotation ? { revisedQuotationId: quotation || null } : {}),
  });
  const errors = { ...missing };
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0]);
      errors[field] ??= issue.message;
    }
  if (canReadCost && margin && !/^-?\d{1,5}(\.\d{1,4})?$/.test(margin))
    errors.marginImpactPct = 'Enter a percentage with up to four decimal places.';
  const budgetHint = !canReadBudget
    ? 'You cannot see the current budget impact; enter it again to save.'
    : undefined;
  if (budgetHint && !budget.trim()) errors.budgetImpact = budgetHint;
  const valid = parsed.success && !Object.keys(errors).length;
  async function save() {
    if (!valid || !parsed.success || busy) return;
    setBusy(true);
    try {
      const result = await writeChangeRequest(request.projectId, 'assess', request.id, parsed.data);
      if (result.error) toast.error(result.error);
      else {
        toast.success('Impact assessment saved.');
        router.refresh();
      }
    } catch {
      toast.error('The assessment could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const addendum = priced && DecimalString.safeParse(npr).success && requiresSignedAddendum(npr);
  return (
    <form
      className={styles.panel}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3>Impact assessment</h3>
      <div className={styles.grid}>
        <Field label="Scope impact" className={styles.wide!} error={errors.scopeImpact}>
          {(control) => (
            <Textarea
              {...control}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              placeholder="Deliverables affected by the change"
              rows={3}
            />
          )}
        </Field>
        <Field label="Effort (hours)" error={errors.effortHours}>
          {(control) => (
            <DecimalInput
              {...control}
              intDigits={6}
              scale={2}
              value={effort}
              onValueChange={setEffort}
            />
          )}
        </Field>
        <Field label="Timeline impact (days)" error={errors.timelineImpactDays}>
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={timeline}
              onChange={(e) => {
                if (/^-?\d{0,4}$/.test(e.target.value)) setTimeline(e.target.value);
              }}
              placeholder="e.g. -2"
            />
          )}
        </Field>
        <Field
          label="Budget impact"
          className={styles.wide!}
          hint={budgetHint}
          error={errors.budgetImpact}
        >
          {(control) => (
            <Textarea
              {...control}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="How the project budget changes"
              rows={3}
            />
          )}
        </Field>
        <Field label="Pricing" error={errors.pricing}>
          {(control) => (
            <Select
              {...control}
              value={pricing}
              onChange={(e) => setPricing(e.target.value)}
              placeholder="Select pricing"
              options={[
                { value: 'priced', label: 'Priced' },
                { value: 'non_priced', label: 'Not priced' },
              ]}
            />
          )}
        </Field>
        {priced && (
          <>
            <Field label="Currency" error={errors.currency}>
              {(control) => (
                <Select
                  {...control}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  placeholder="Select currency"
                  options={CURRENCIES.map((c) => ({ value: c, label: c }))}
                />
              )}
            </Field>
            <Field
              label="Amount"
              error={errors.amount}
              help="Positive adds to the order; negative reduces it."
            >
              {(control) => (
                <SignedAmount
                  control={control}
                  currency={(currency || 'NPR') as Currency}
                  value={amount}
                  onChange={setAmount}
                />
              )}
            </Field>
            <Field label="NPR equivalent" error={errors.nprEquivalent}>
              {(control) => (
                <SignedAmount
                  control={control}
                  currency="NPR"
                  value={npr}
                  onChange={setEquivalent}
                  readOnly={currency === 'NPR'}
                />
              )}
            </Field>
          </>
        )}
        {canReadCost && (
          <>
            <Field label="Internal cost impact (NPR)" error={errors.internalCostImpactNpr}>
              {(control) => (
                <SignedAmount control={control} currency="NPR" value={cost} onChange={setCost} />
              )}
            </Field>
            <Field label="Margin impact (%)" error={errors.marginImpactPct}>
              {(control) => (
                <Input
                  {...control}
                  inputMode="decimal"
                  value={margin}
                  onChange={(e) => {
                    if (/^-?\d{0,5}(\.\d{0,4})?$/.test(e.target.value)) setMargin(e.target.value);
                  }}
                />
              )}
            </Field>
          </>
        )}
        {quotations.length > 0 && (
          <Field label="Revised quotation" optional className={styles.wide!}>
            {(control) => (
              <Combobox
                id={control.id}
                labelledBy={control['aria-labelledby']}
                describedBy={control['aria-describedby']}
                options={quotations}
                value={quotation}
                onChange={setQuotation}
                open={quoteOpen}
                onOpenChange={setQuoteOpen}
                placeholder="Search quotations"
              />
            )}
          </Field>
        )}
      </div>
      {addendum && (
        <Alert tone="warning">Signed addendum needed: the change is above NPR 100,000</Alert>
      )}
      <div className={styles.actions}>
        <Tooltip content={!valid ? 'Complete all required fields to save.' : null}>
          <span tabIndex={!valid ? 0 : undefined}>
            <Button type="submit" disabled={!valid || busy}>
              {busy ? 'Saving…' : 'Save assessment'}
            </Button>
          </span>
        </Tooltip>
      </div>
    </form>
  );
}
