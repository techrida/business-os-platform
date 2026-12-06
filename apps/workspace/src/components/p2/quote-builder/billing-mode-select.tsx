'use client';

// How a quotation (and the order it becomes) is billed (P7 C22). The builder offers a fixed schedule or time and
// materials; "Recurring" comes with C21. The labels live in @/lib/billing-mode-label.
import { Field, Select } from '@/components/ui/field';
import { BILLING_MODE_LABEL } from '@/lib/billing-mode-label';

export type BuilderBillingMode = 'schedule' | 'time_material';

const OFFERED: readonly BuilderBillingMode[] = ['schedule', 'time_material'];

export function BillingModeSelect({
  value,
  disabled,
  onChange,
}: {
  value: BuilderBillingMode;
  disabled: boolean;
  onChange: (value: BuilderBillingMode) => void;
}) {
  return (
    <Field label="Billing">
      {(control) => (
        <Select
          name="billingMode"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as BuilderBillingMode)}
          {...control}
        >
          {OFFERED.map((mode) => (
            <option key={mode} value={mode}>
              {BILLING_MODE_LABEL[mode]}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
