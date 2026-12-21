// G2 (P7 unit F25, R-17): the real close module with the inventory check omitted refuses hard close naming inventory.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/gl-close.wiring.integration.test.ts
import 'reflect-metadata';

import { Global, HttpException, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { StockCloseReadService } from '../../payables/bills/stock-match/stock-close-read.service';
import { StockMatchModule } from '../../payables/bills/stock-match/stock-match.module';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPeriodsCaller } from '../periods/gl-periods.caller';
import { GlPeriodsController } from '../periods/gl-periods.controller';
import { GlPeriodsModule } from '../periods/gl-periods.module';
import {
  createPeriodsHarness,
  key,
  type PeriodsHarness,
  type PeriodsWorld,
} from '../periods/test/harness';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseModule } from './gl-close.module';
import { GlCloseService } from './gl-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let h: PeriodsHarness;
let w: PeriodsWorld;
let periods: GlPeriodsController;
let closeCtl: GlCloseController;
let registry: CloseCheckRegistry;

beforeAll(async () => {
  h = await createPeriodsHarness({ maxAppPool: 8, correlationId: 'gl-close-wiring-test' });
  w = await h.newWorld({ skipWorkflow: true, liveBooks: true });
  const events = new EventsService();
  const roleCache = new RoleCache(h.db);

  @Global()
  @Module({
    providers: [
      { provide: DB, useValue: h.db },
      { provide: EventsService, useValue: events },
      { provide: RoleCache, useValue: roleCache },
      { provide: TenantRunner, useValue: new TenantRunner(h.db) },
    ],
    exports: [DB, EventsService, RoleCache, TenantRunner],
  })
  class TestGlobalsModule {}

  @Module({
    providers: [{ provide: AuditService, useValue: h.audit }],
    exports: [AuditService],
  })
  class TestAuditModule {}

  @Module({
    providers: [{ provide: ApprovalsService, useValue: h.approvals }],
    exports: [ApprovalsService],
  })
  class TestApprovalsModule {}

  @Module({
    providers: [{ provide: StockCloseReadService, useValue: {} }],
    exports: [StockCloseReadService],
  })
  class TestStockMatchModule {}

  const moduleRef = h.trackModule(
    await Test.createTestingModule({
      imports: [TestGlobalsModule, GlPeriodsModule, GlCloseModule],
    })
      .overrideModule(AuditModule)
      .useModule(TestAuditModule)
      .overrideModule(ApprovalsModule)
      .useModule(TestApprovalsModule)
      .overrideModule(StockMatchModule)
      .useModule(TestStockMatchModule)
      .overrideProvider(GlPeriodsCaller)
      .useValue(h.caller)
      .overrideProvider(GlCloseCaller)
      .useValue(h.caller)
      .overrideProvider(GlPosterService)
      .useValue({ unpostedCount: vi.fn(() => Promise.resolve(0)) })
      .overrideProvider(NotifyService)
      .useValue({ notifyUser: vi.fn(), notifyRole: vi.fn() })
      .overrideProvider(InventoryCloseCheck)
      .useValue({})
      .compile(),
  );
  await moduleRef.init();

  periods = moduleRef.get(GlPeriodsController);
  closeCtl = moduleRef.get(GlCloseController);
  registry = moduleRef.get(CloseCheckRegistry);
  registerPassingChecks(registry, ['inventory']);
  // The real close service installed its hook on init.
  moduleRef.get(GlCloseService);
}, 180_000);

afterAll(async () => {
  await h?.close();
});

describe('GlCloseModule close-check wiring (R-17)', () => {
  it('the real close module with the inventory check omitted refuses hard close naming inventory', async () => {
    h.as(w, w.finance1, 'finance');
    const year = await periods.createYear(key(), { fiscalYear: '2082/83' });
    const first = year.periods[0]!;
    const soft = await periods.softClose(first.id, key(), {
      expectedVersion: first.version,
    });

    h.as(w, w.finance2!, 'finance');
    let dto = await closeCtl.getChecklist(soft.id);
    for (const item of dto.items) {
      if (item.key === 'inventory') continue;
      dto = await closeCtl.sign(soft.id, item.key, key(), {
        expectedVersion: item.version,
      });
    }
    const refused = await periods
      .hardClose(soft.id, key(), { expectedVersion: soft.version })
      .catch((e: unknown) => e);
    if (!(refused instanceof HttpException)) throw new Error('expected HttpException');
    expect(refused.getStatus()).toBe(409);
    expect(refused.getResponse()).toMatchObject({
      code: 'close_check_missing',
      message: 'No close check is installed for inventory',
      details: { keys: 'inventory' },
    });
    h.as(w, w.finance1, 'finance');
    expect((await periods.listYears())[0]!.periods[0]!.status).toBe('soft_closed');
  });
});
