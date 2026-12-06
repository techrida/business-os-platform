// Demo rows of the Platform lane (P7, X-U08): the proposed People grid and the payroll demo grants, and the
// Nuts and Bolts Suppliers vendor row.
import type { Permission, RoleKey } from '@bos/contracts';

import type { DemoSeedContext } from './context.js';

/** Card A-11 option (a) for payroll, on demo stacks only. Production: Kuu names the holders. */
export const DEMO_PAYROLL_GRANTS: Partial<Record<RoleKey, Partial<Record<Permission, 'all'>>>> = {
  finance: {
    'payroll.config.write': 'all',
    'payroll.salary.read': 'all',
    'payroll.salary.write': 'all',
    'payroll.run.read': 'all',
    'payroll.run.prepare': 'all',
    'payroll.payslip.read': 'all',
    'payroll.report.read': 'all',
    'payroll.payout.read': 'all',
  },
  hr: {
    'payroll.salary.read': 'all',
    'payroll.run.read': 'all',
    'payroll.payslip.publish': 'all',
    'payroll.payslip.read': 'all',
    'payroll.report.read': 'all',
  },
  accountant: {
    'payroll.run.read': 'all',
    'payroll.report.read': 'all',
  },
};

export async function seedDemoPlatform(_ctx: DemoSeedContext): Promise<void> {
  throw new Error('not implemented');
}
