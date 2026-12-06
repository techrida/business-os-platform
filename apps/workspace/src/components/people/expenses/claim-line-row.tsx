'use client';

import type { ExpenseCategoryDto, ExpensePaymentMethod, ExpensePolicyFlag } from '@bos/contracts';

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

export function ClaimLineRow(_props: ClaimLineRowProps): React.JSX.Element {
  throw new Error('not implemented');
}
