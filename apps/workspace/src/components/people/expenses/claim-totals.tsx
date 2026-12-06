export interface ClaimTotalsProps {
  totalNpr: string;
  reimbursableNpr: string;
  advanceAppliedNpr: string;
  payableNpr: string;
}

/** The claim's NPR totals as the API computed them; the company-paid part is total minus reimbursable. */
export function ClaimTotals(_props: ClaimTotalsProps): React.JSX.Element {
  throw new Error('not implemented');
}
