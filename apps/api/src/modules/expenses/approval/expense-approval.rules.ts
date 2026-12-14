import {
  PEOPLE_EXPENSE_CLAIM_APPROVED,
  type PostingEventV2,
} from '@bos/contracts';
import { parseDecimal } from '@bos/money-rules';

import { expenseBandFor } from '../expenses.rules';

export const EXPENSE_FINAL_STATUSES = ['approved', 'settled', 'paid'] as const;
export interface BandSettings {
  managementNpr: string;
  founderNpr: string;
}

/** The facts of a claim, as billFactsOf does for a bill. Band edges use strict greater-than checks. */
export function expenseFactsOf(input: {
  totalNpr: string;
  overPolicy: boolean;
  lineManagerUserId: string | null;
  bands: BandSettings;
}): {
  lineManagerUserId: string | null;
  amountNpr: string;
  band: 'none' | 'management' | 'founder';
  overPolicy: boolean;
} {
  const amount = parseDecimal(input.totalNpr);
  return {
    lineManagerUserId: input.lineManagerUserId,
    amountNpr: amount.toFixed(2),
    band: expenseBandFor(amount.toFixed(2), input.bands),
    overPolicy: input.overPolicy,
  };
}

export interface PostingLine {
  amountNpr: string;
  reimbursable: boolean;
  expenseAccountId: string;
  projectId: string | null;
  costCenterId: string | null;
  description: string | null;
}

export interface PostingClaim {
  id: string;
  number: string;
  employeeId: string;
  projectId: string | null;
  costCenterId: string;
  advanceId: string | null;
  advanceAppliedNpr: string;
}

/** The one approval event for a claim, or null when there is no reimbursable expense component. */
export function claimPostingEvent(
  claim: PostingClaim,
  lines: readonly PostingLine[],
  days: { accountingDate: string; documentDate: string },
): PostingEventV2 | null {
  const components: PostingEventV2['components'] = [];
  for (const line of lines) {
    if (!line.reimbursable) continue;
    const dims: NonNullable<PostingEventV2['components'][number]['dims']> = {
      employeeId: claim.employeeId,
    };
    const projectId = line.projectId ?? claim.projectId;
    if (projectId !== null) dims.projectId = projectId;
    dims.costCenterId = line.costCenterId ?? claim.costCenterId;
    components.push({
      key: 'expense',
      amount: line.amountNpr,
      amountNpr: line.amountNpr,
      link: { ownerType: 'expense_account', ownerId: line.expenseAccountId },
      dims,
      ...(line.description ? { memo: line.description.slice(0, 500) } : {}),
    });
  }

  if (parseDecimal(claim.advanceAppliedNpr).gt(0) && claim.advanceId !== null) {
    components.push({
      key: 'advance_applied',
      amount: claim.advanceAppliedNpr,
      amountNpr: claim.advanceAppliedNpr,
      link: { ownerType: 'travel_advance', ownerId: claim.advanceId },
      dims: { employeeId: claim.employeeId },
    });
  }

  if (!components.some((component) => component.key === 'expense')) return null;
  return {
    eventType: PEOPLE_EXPENSE_CLAIM_APPROVED,
    sourceType: 'expense_claim',
    sourceId: claim.id,
    accountingDate: days.accountingDate,
    documentDate: days.documentDate,
    documentNumber: claim.number,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'employee', id: claim.employeeId },
    components,
  };
}
