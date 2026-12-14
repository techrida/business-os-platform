// Finance lane: Overview cards. Only Finance units edit this file.
import { PaymentsToConfirmCard } from './finance/payments-to-confirm-card';
import { CashPositionCard } from './finance/cash-position-card';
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
];
