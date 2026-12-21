import { z } from 'zod';

import type { DomainEventDefinition } from './registry.js';

/** Finance's domain events. Only Finance units edit this file. */
export const FINANCE_DOMAIN_EVENTS: readonly DomainEventDefinition[] = [
  {
    type: 'payout.confirmed',
    version: 1,
    owner: 'finance',
    entityType: 'payouts',
    description: 'A payment the company made was confirmed by a second person and numbered.',
    payload: z.strictObject({
      payoutId: z.guid(),
      payeeKind: z.enum(['vendor', 'tax_authority', 'employee']),
      number: z.string(),
      paidOn: z.string(),
    }),
    webhook: false,
  },
  {
    type: 'fiscal_period.closed',
    version: 1,
    owner: 'finance',
    entityType: 'fiscal_periods',
    description: 'An accounting period was hard closed.',
    payload: z.strictObject({ periodId: z.guid(), name: z.string(), endDate: z.string() }),
    webhook: false,
  },
  {
    type: 'payslip.published',
    version: 1,
    owner: 'finance',
    entityType: 'payslips',
    description: 'A payslip was published to its employee.',
    payload: z.strictObject({ payslipId: z.guid(), periodName: z.string() }),
    webhook: false,
  },
];
