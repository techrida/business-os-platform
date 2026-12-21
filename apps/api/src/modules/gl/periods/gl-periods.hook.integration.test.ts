// G1 (P7 unit F25, R-17): hard close is refused when no close checklist hook is installed.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/periods/gl-periods.hook.integration.test.ts
import 'reflect-metadata';

import { PERIOD_CLOSE_ITEM_KEYS } from '@bos/contracts';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB } from '../../../platform/db/db.module';
import { EventsService } from '../../../platform/events/events.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodReopenSubject } from './gl-period-reopen.subject';
import { GlPeriodsCaller } from './gl-periods.caller';
import { GlPeriodsController } from './gl-periods.controller';
import { GlPeriodsService } from './gl-periods.service';
import {
  createPeriodsHarness,
  dummyGlPoster,
  key,
  type PeriodsHarness,
  type PeriodsWorld as World,
} from './test/harness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let h: PeriodsHarness;
let controller: GlPeriodsController;

async function countClosedEvents(w: World, periodId: string): Promise<number> {
  const { rows } = await h.ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.domain_events
     WHERE tenant_id = $1 AND type = 'fiscal_period.closed' AND entity_id = $2`,
    [w.scope.tenantId, periodId],
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  h = await createPeriodsHarness({ maxAppPool: 6, correlationId: 'gl-periods-hook-test' });
  const events = new EventsService();
  const checks = new CloseCheckRegistry();
  for (const itemKey of PERIOD_CLOSE_ITEM_KEYS) {
    checks.register({
      key: itemKey,
      run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Done' }),
    });
  }
  const roleCache = new RoleCache(h.db);
  const moduleRef = h.trackModule(
    await Test.createTestingModule({
      controllers: [GlPeriodsController],
      providers: [
        GlPeriodsService,
        { provide: DB, useValue: h.db },
        { provide: GlPeriodsCaller, useValue: h.caller },
        { provide: AuditService, useValue: h.audit },
        { provide: ApprovalsService, useValue: h.approvals },
        { provide: EventsService, useValue: events },
        { provide: CloseCheckRegistry, useValue: checks },
        { provide: GlPosterService, useValue: dummyGlPoster() },
        { provide: RoleCache, useValue: roleCache },
      ],
    }).compile(),
  );
  const periodsService = moduleRef.get(GlPeriodsService);
  h.approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
  controller = moduleRef.get(GlPeriodsController);
}, 180_000);

afterAll(async () => {
  await h?.close();
});

describe('hard close without a close checklist hook', () => {
  it('hard close is refused when no close checklist hook is installed', async () => {
    const w = await h.newWorld({ skipWorkflow: true, liveBooks: true });
    h.as(w, w.finance1, 'finance');
    const year = await controller.createYear(key(), { fiscalYear: '2082/83' });
    const first = year.periods[0]!;
    const soft = await controller.softClose(first.id, key(), {
      expectedVersion: first.version,
    });
    expect(soft.status).toBe('soft_closed');

    h.as(w, w.finance2!, 'finance');
    const refused = controller.hardClose(soft.id, key(), { expectedVersion: soft.version });
    await expect(refused).rejects.toThrow(/close checklist hook/);

    const { rows } = await h.ownerPool.query<{ status: string }>(
      'SELECT status FROM app.fiscal_periods WHERE id = $1',
      [soft.id],
    );
    expect(rows[0]?.status).toBe('soft_closed');
    expect(await countClosedEvents(w, soft.id)).toBe(0);
  });
});
