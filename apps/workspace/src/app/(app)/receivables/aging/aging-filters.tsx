'use client';

import type { AgingGroupBy } from '@bos/contracts';

export interface AgingFiltersProps {
  groupBy: AgingGroupBy;
  /** The as-of day in the URL, or '' for today. */
  asOf: string;
  /** Latest day the picker offers: the Kathmandu today. */
  maxAsOf: string;
  customer: string;
  currency: string;
  /** null when the customers could not be read: the customer filter is then left out. */
  customerOptions: readonly { value: string; label: string }[] | null;
}

export function AgingFilters(_props: AgingFiltersProps): React.JSX.Element {
  return null as unknown as React.JSX.Element;
}
