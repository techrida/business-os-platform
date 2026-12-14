// Finance lane: Overview cards. Only Finance units edit this file.
import { PaymentsToConfirmCard } from './finance/payments-to-confirm-card';
import { CashPositionCard } from './finance/cash-position-card';
import { PostingExceptionsCard } from './finance/posting-exceptions-card';
import type { OverviewCardEntry } from './types';

export const FINANCE_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  {
    id: 'finance.payments-to-confirm',
    slot: 'needs-you',
    order: 10,
    permission: 'payables.payout.confirm',
    Card: PaymentsToConfirmCard,
  },
  {
    id: 'finance.cash-position',
    slot: 'your-numbers',
    order: 10,
    permission: 'bank.read',
    Card: CashPositionCard,
  },
  {
    id: 'finance.posting-exceptions',
    slot: 'needs-you',
    order: 20,
    permission: 'gl.exception.resolve',
    Card: PostingExceptionsCard,
  },
];
