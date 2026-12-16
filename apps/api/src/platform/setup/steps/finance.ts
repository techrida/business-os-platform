import type { SetupStep } from '../setup-step';

export const FINANCE_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'chart-of-accounts',
    label: 'Chart of accounts',
    href: '/accounting/accounts',
    order: 70,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'opening-balances',
    label: 'Opening balances',
    href: '/accounting/opening',
    order: 80,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
];
