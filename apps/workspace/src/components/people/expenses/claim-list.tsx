import type { ExpenseClaimListItemDto } from '@bos/contracts';

export interface ClaimListProps {
  claims: readonly ExpenseClaimListItemDto[];
  canCreate: boolean;
}

/** The caller's own claims: number, date, purpose, NPR total and status; an empty state with `New claim`. */
export function ClaimList(_props: ClaimListProps): React.JSX.Element {
  throw new Error('not implemented');
}
