import { getSetting } from '@/lib/api-admin';
import { listCostCenters } from '@/lib/api-procurement';
import { listProjects } from '@/lib/api-projects';
import type { Session } from '@/lib/session';

import { section } from '../../settings/section';

export function parseSettlementDays(value: unknown): number | null {
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 365 ? numeric : null;
}

export async function loadAdvanceFormData(session: Session) {
  const [costCenters, projects, settlement] = await Promise.all([
    section('view cost centres', () =>
      listCostCenters(session).then((all) =>
        all.filter((center) => center.active).map(({ id, name }) => ({ id, name })),
      ),
    ),
    section('view projects', () =>
      listProjects(session).then((page) => page.items.map(({ id, name }) => ({ id, name }))),
    ),
    section('view the advance settlement period', () =>
      getSetting(session, 'expense.advance.settlement_days'),
    ),
  ]);
  return {
    costCenters,
    projects,
    settlementDays: settlement.ok ? parseSettlementDays(settlement.data.value) : undefined,
  };
}
