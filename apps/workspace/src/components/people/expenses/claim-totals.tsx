import { Dec } from '@bos/locale';

import { nprText } from '@/components/people/labels/expenses';

import styles from './expenses.module.css';

export interface ClaimTotalsProps {
  totalNpr: string;
  reimbursableNpr: string;
  advanceAppliedNpr: string;
  payableNpr: string;
}

/** The claim's NPR totals as the API computed them; the company-paid part is total minus reimbursable. */
export function ClaimTotals({
  totalNpr,
  reimbursableNpr,
  advanceAppliedNpr,
  payableNpr,
}: ClaimTotalsProps) {
  const companyPaid = new Dec(totalNpr).minus(reimbursableNpr).toFixed(2);
  return (
    <dl className={styles.totals}>
      <div className={styles.total}>
        <dt>Total (NPR)</dt>
        <dd>{nprText(totalNpr)}</dd>
      </div>
      <div className={styles.total}>
        <dt>Paid by the company</dt>
        <dd>{nprText(companyPaid)}</dd>
      </div>
      {new Dec(advanceAppliedNpr).isZero() ? null : (
        <div className={styles.total}>
          <dt>Advance applied</dt>
          <dd>{nprText(advanceAppliedNpr)}</dd>
        </div>
      )}
      <div className={`${styles.total} ${styles.payable}`}>
        <dt>Payable to you</dt>
        <dd>{nprText(payableNpr)}</dd>
      </div>
    </dl>
  );
}
