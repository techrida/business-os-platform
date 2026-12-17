// Test world of the performance tests (P7 unit H24): entity A1 with HR user U, employees E1, E2 (with logins), E3
// (active, no login), E5 (exited) and manager M (with a login); entity A2 of the same tenant with E4. The services
// are built by hand with a stub notifier and a fixed clock (Kathmandu day 2026-12-07). Built on the structure
// harness of H03. Left out of the build (src/**/test/**).
import type { Scope } from '@bos/contracts';
import { users } from '@bos/db';
import { eq, type SQL } from 'drizzle-orm';
import { vi } from 'vitest';

import type { NotifyService } from '../../../platform/notify/notify.service';
import type { DbTransaction } from '../../../platform/db/tx';
import {
  addEmployee,
  addEntity,
  addManagerRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  inTx,
  type Drizzle,
  type StructureWorld,
} from '../../employees/structure/test/harness';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { PerformanceCyclesService } from '../cycles.service';
import { PerformanceTemplatesService } from '../templates.service';
import { PerformanceReleaseService } from '../moderation/review-release.service';

export const PERFORMANCE_GRANTS = new Map<string, Scope>([['performance.manage', 'all']]);

/** The Kathmandu day of this clock is 2026-12-07 (03:15 UTC is 09:00 in Kathmandu). */
export const CLOCK = (): Date => new Date('2026-12-07T03:15:00Z');

export interface NotifyStub {
  notifyUser: ReturnType<
    typeof vi.fn<
      (tx: DbTransaction, n: Parameters<NotifyService['notifyUser']>[1]) => Promise<void>
    >
  >;
}

export interface PerformanceWorld {
  a1: StructureWorld;
  a2: StructureWorld;
  hrUserId: string;
  /** U's display name, or email when it has none: the actor name of the notices. */
  hrName: string;
  e1: { employeeId: string; userId: string | null };
  e2: { employeeId: string; userId: string | null };
  e3: string;
  e4: string;
  e5: string;
  m: { employeeId: string; userId: string | null };
  notify: NotifyStub;
  templates: PerformanceTemplatesService;
  cycles: PerformanceCyclesService;
  /** The same services called by HR from entity A2. */
  templatesA2: PerformanceTemplatesService;
  cyclesA2: PerformanceCyclesService;
  /** A functional manager row (the H03 table): `employeeId` reports to `managerId` from `from`. */
  setManager(employeeId: string, managerId: string, from: string): Promise<string>;
  /** One SQL statement in a write transaction of entity A1. */
  exec(statement: SQL): Promise<void>;
  close(): Promise<void>;
}

function servicesOf(w: StructureWorld, notify: NotifyStub) {
  const caller = fakeCaller(w, PERFORMANCE_GRANTS);
  const { employees } = buildServices(w, fakeCaller(w, PERFORMANCE_GRANTS));
  return {
    templates: new PerformanceTemplatesService(w.db, caller),
    cycles: new PerformanceCyclesService(
      w.db,
      caller,
      employees,
      new ReportingLineService(),
      notify as unknown as NotifyService,
      CLOCK,
      new PerformanceReleaseService(notify as unknown as NotifyService, employees),
    ),
  };
}

export async function performanceWorld(drizzle: Drizzle): Promise<PerformanceWorld> {
  const a1 = await createStructureWorld(drizzle);
  const a2 = await addEntity(a1);
  const notify: NotifyStub = { notifyUser: vi.fn(() => Promise.resolve(undefined)) };
  const e1 = await addEmployee(a1, { withLogin: true, legalName: 'Asha One' });
  const e2 = await addEmployee(a1, { withLogin: true, legalName: 'Bikash Two' });
  const e3 = (await addEmployee(a1, { legalName: 'Chandra Three' })).employeeId;
  const e5 = (await addEmployee(a1, { status: 'exited', legalName: 'Esha Five' })).employeeId;
  const m = await addEmployee(a1, { withLogin: true, legalName: 'Maya Manager' });
  const e4 = (await addEmployee(a2, { legalName: 'Dipak Four' })).employeeId;
  const [hr] = await inTx(
    a1,
    async (tx) =>
      await tx
        .select({ displayName: users.displayName, email: users.email })
        .from(users)
        .where(eq(users.id, a1.hrUserId)),
  );
  const one = servicesOf(a1, notify);
  const two = servicesOf(a2, notify);
  return {
    a1,
    a2,
    hrUserId: a1.hrUserId,
    hrName: hr?.displayName ?? hr?.email ?? 'HR',
    e1,
    e2,
    e3,
    e4,
    e5,
    m,
    notify,
    templates: one.templates,
    cycles: one.cycles,
    templatesA2: two.templates,
    cyclesA2: two.cycles,
    setManager: (employeeId, managerId, from) => addManagerRow(a1, employeeId, managerId, from),
    exec: (statement) => exec(a1, statement),
    close: () => closeStructureWorld(a1),
  };
}
