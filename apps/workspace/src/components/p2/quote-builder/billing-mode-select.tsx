'use client';

// How a quotation (and the order it becomes) is billed (P7 C22). The builder offers a fixed schedule or time and
// materials; "Recurring" comes with C21. BILLING_MODE_LABEL also labels the order page's badge.
import type { SalesOrderBillingMode } from '@bos/contracts';

import { Field, Select } from '@/components/ui/field';

export type BuilderBillingMode = 'schedule' | 'time_material';

export const BILLING_MODE_LABEL: Record<SalesOrderBillingMode, string> = {
  schedule: 'Fixed schedule',
  time_material: 'Time and materials',
  recurring: 'Recurring',
};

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
