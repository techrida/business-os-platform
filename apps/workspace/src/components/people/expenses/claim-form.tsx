'use client';

import type { ExpenseCategoryDto, ExpenseClaimDto } from '@bos/contracts';

export interface ClaimFormProps {
  claim: ExpenseClaimDto | null;
  categories: readonly ExpenseCategoryDto[];
  costCenters: readonly { id: string; code: string; name: string }[];
  projects: readonly { id: string; name: string }[];
  today: string;
  /** ClaimForm renders PhoneTaskLayout itself, so its client state can drive the primary action. */
  layout: { title: string; backHref: string; primaryLabel: 'Submit claim' | 'Submit' };
}

/** The whole create and edit screen of a claim: header, lines with receipts, totals, Save draft and Submit. */
export function ClaimForm(_props: ClaimFormProps): React.JSX.Element {
  throw new Error('not implemented');
}
