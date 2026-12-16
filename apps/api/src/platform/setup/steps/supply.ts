import type { SetupStep } from '../setup-step';

export const SUPPLY_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'warehouses',
    label: 'Warehouses',
    href: '/settings/inventory/warehouses',
    order: 100,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
];
