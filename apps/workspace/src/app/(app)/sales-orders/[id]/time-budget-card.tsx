// A T&M order's time budget (P7 C22): the order value, what is billed from approved hours, and what is left.
import type { Currency, TimeBudget } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { FactList, Panel } from '@/components/ui/panel';
import { money } from '@/lib/kernel-format';

export function TimeBudgetCard({
  budget,
  currency,
  numberSystems,
}: {
  budget: TimeBudget;
  currency: Currency;
  numberSystems: NumberSystems;
}) {
  return (
    <Panel title="Time budget">
      <FactList
        facts={[
          { key: 'total', label: 'Budget', value: money(budget.total, currency, numberSystems) },
          { key: 'used', label: 'Billed', value: money(budget.used, currency, numberSystems) },
          { key: 'left', label: 'Left', value: money(budget.left, currency, numberSystems) },
        ]}
      />
    </Panel>
  );
}
