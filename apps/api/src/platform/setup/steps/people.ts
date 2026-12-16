import type { SetupStep } from '../setup-step';

export const PEOPLE_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'holidays-leave-types',
    label: 'Holidays and leave types',
    href: '/settings/people/calendar',
    order: 90,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
];
