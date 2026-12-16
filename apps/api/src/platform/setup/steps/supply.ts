import { scoped, warehouses } from '@bos/db';
import { eq } from 'drizzle-orm';

import type { SetupStep } from '../setup-step';

export const SUPPLY_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'warehouses',
    label: 'Warehouses',
    href: '/settings/inventory/warehouses',
    order: 100,
    async isDone(tx, scope) {
      const rows = await tx
        .select({ id: warehouses.id })
        .from(warehouses)
        .where(scoped(scope).where(warehouses, eq(warehouses.status, 'active')))
        .limit(1);
      return rows.length > 0;
    },
  },
];
