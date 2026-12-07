'use client';

import {
  EXPENSE_PAYMENT_METHODS,
  type ExpenseCategoryDto,
  type ExpensePaymentMethod,
  type ExpensePolicyFlag,
} from '@bos/contracts';

import {
  EXPENSE_PAYMENT_METHOD_LABELS,
  EXPENSE_POLICY_FLAG_LABELS,
  nprText,
} from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';

import styles from './expenses.module.css';
import { ReceiptCapture } from './receipt-capture';

/** One line as the form holds it; `amountNpr` and `policyFlags` are what the API answered at the last save. */
export interface ClaimLineDraft {
  key: string;
  id?: string | undefined;
  expenseDate: string;
  categoryId: string;
  merchant: string;
  paymentMethod: ExpensePaymentMethod;
  currency: 'NPR' | 'INR' | 'USD';
  amount: string;
  taxAmount: string;
  description?: string | null;
  costCenterId?: string | null;
  projectId?: string | null;
  receiptDocumentIds: string[];
  amountNpr?: string | undefined;
  policyFlags?: ExpensePolicyFlag[] | undefined;
}

export interface ClaimLineRowProps {
  index: number;
  line: ClaimLineDraft;
  categories: readonly ExpenseCategoryDto[];
  claimId: string | null;
  ensureClaim: () => Promise<string | null>;
  onChange: (line: ClaimLineDraft) => void;
  onRemove: () => void;
  disabled?: boolean | undefined;
}

const LINE_CURRENCIES = ['NPR', 'INR', 'USD'] as const;
const isLineCurrency = (value: string): value is ClaimLineDraft['currency'] =>
  (LINE_CURRENCIES as readonly string[]).includes(value);
const isPaymentMethod = (value: string): value is ExpensePaymentMethod =>
  (EXPENSE_PAYMENT_METHODS as readonly string[]).includes(value);

export function ClaimLineRow({
  index,
  line,
  categories,
  claimId,
  ensureClaim,
  onChange,
  onRemove,
  disabled,
}: ClaimLineRowProps) {
  const number = index + 1;
  const categoryOptions = [
    { value: '', label: 'Choose a category' },
    ...categories.filter((c) => c.status === 'active').map((c) => ({ value: c.id, label: c.name })),
  ];
  return (
    <fieldset className={styles.line} disabled={disabled}>
      <legend className={styles.lineLegend}>{`Line ${number}`}</legend>
      <div className={styles.lineFields}>
        <Field label="Category">
          {(control) => (
            <Select
              {...control}
              required
              options={categoryOptions}
              value={line.categoryId}
              onChange={(e) => onChange({ ...line, categoryId: e.target.value })}
            />
          )}
        </Field>
        <Field label="Date">
          {(control) => (
            <DatePicker
              {...control}
              name={`lines.${index}.expenseDate`}
              validation="aria"
              required
              value={line.expenseDate}
              onChange={(value) => onChange({ ...line, expenseDate: value })}
            />
          )}
        </Field>
        <Field label="Amount">
          {(control) => (
            <MoneyInput
              {...control}
              currency={line.currency}
              required
              value={line.amount}
              onValueChange={(value) => onChange({ ...line, amount: value })}
            />
          )}
        </Field>
        <Field label="Currency">
          {(control) => (
            <Select
              {...control}
              options={LINE_CURRENCIES.map((c) => ({ value: c, label: c }))}
              value={line.currency}
              onChange={(e) => {
                if (isLineCurrency(e.target.value)) onChange({ ...line, currency: e.target.value });
              }}
            />
          )}
        </Field>
        <Field label="Paid by">
          {(control) => (
            <Select
              {...control}
              options={EXPENSE_PAYMENT_METHODS.map((m) => ({
                value: m,
                label: EXPENSE_PAYMENT_METHOD_LABELS[m],
              }))}
              value={line.paymentMethod}
              onChange={(e) => {
                if (isPaymentMethod(e.target.value))
                  onChange({ ...line, paymentMethod: e.target.value });
              }}
            />
          )}
        </Field>
        <Field label="Merchant" optional>
          {(control) => (
            <Input
              {...control}
              maxLength={200}
              autoComplete="off"
              value={line.merchant}
              onChange={(e) => onChange({ ...line, merchant: e.target.value })}
            />
          )}
        </Field>
      </div>
      <ReceiptCapture
        claimId={claimId}
        ensureClaim={ensureClaim}
        documentIds={line.receiptDocumentIds}
        onChange={(ids) => onChange({ ...line, receiptDocumentIds: ids })}
        disabled={disabled}
      />
      {(line.amountNpr && line.currency !== 'NPR') || (line.policyFlags?.length ?? 0) > 0 ? (
        <div className={styles.lineResult}>
          {line.amountNpr && line.currency !== 'NPR' ? (
            <p className={styles.converted}>{`${nprText(line.amountNpr)} at the saved rate`}</p>
          ) : null}
          {line.policyFlags?.map((flag) => (
            <Badge key={flag} tone={flag === 'over_limit_block' ? 'error' : 'warning'}>
              {EXPENSE_POLICY_FLAG_LABELS[flag]}
            </Badge>
          ))}
        </div>
      ) : null}
      <div className={styles.lineActions}>
        <Button variant="ghost" onClick={onRemove} aria-label={`Remove line ${number}`}>
          Remove
        </Button>
      </div>
    </fieldset>
  );
}
