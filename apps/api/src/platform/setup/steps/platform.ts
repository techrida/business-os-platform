import type { SetupStep } from '../setup-step';

export const PLATFORM_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'company-profile',
    label: 'Company profile and logo',
    href: '/settings/company',
    order: 10,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'currencies',
    label: 'Currencies and exchange rates',
    href: '/settings/currencies',
    order: 20,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'tax-codes',
    label: 'Tax codes',
    href: '/settings/tax',
    order: 30,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'numbering',
    label: 'Document numbering',
    href: '/settings/numbering',
    order: 40,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'departments',
    label: 'Departments',
    href: '/settings/departments',
    order: 50,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
  {
    key: 'workflows',
    label: 'Approval workflows',
    href: '/settings/workflows',
    order: 60,
    async isDone(tx, scope) {
      void tx;
      void scope;
      throw new Error('not implemented');
    },
  },
];
