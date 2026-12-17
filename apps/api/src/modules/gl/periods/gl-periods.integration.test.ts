// Integration tests of GlPeriodsController / GlPeriodsService (P7 unit F05, tests S1 to S13 plus R-91 and
// workflow-safety checks) on a real Postgres (Testcontainers).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/periods/gl-periods.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  FiscalPeriodDtoSchema,
  FiscalYearDtoSchema,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  PERIOD_CLOSE_ITEM_KEYS,
  PeriodPolicyDtoSchema,
  type CloseCheckResult,
  type FiscalPeriodDto,
  type FiscalYearDto,
  type PeriodCloseItemKey,
  type RoleKey,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { bsPeriodsOf } from '@bos/locale';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB } from '../../../platform/db/db.module';
import { systemActor, withTx } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodReopenSubject } from './gl-period-reopen.subject';
import { GlPeriodsCaller } from './gl-periods.caller';
import { GlPeriodsController } from './gl-periods.controller';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from './gl-periods.rules';
import { GlPeriodError, GlPeriodsService, type PeriodCloseHook } from './gl-periods.service';
import {
  bodyOf,
  createPeriodsHarness,
  dummyGlPoster,
  httpErrorOf,
  key,
  type PeriodsHarness,
  type PeriodsWorld as World,
} from './test/harness';

// F05's own hard close tests run without F25's checklist. This stand-in applies the registry rules F05's step 4 had
// (R-17: a missing key, then a failing check). The real hook is GlCloseService (P7 unit F25), tested in gl-close.*.test.ts.
function registryOnlyHook(checks: CloseCheckRegistry): PeriodCloseHook {
  return {
    async beforeHardClose(tx, scope, period) {
      const results = await checks.runAll(tx, scope, {
        id: period.id,
        startDate: period.startDate,
        endDate: period.endDate,
      });
      const missing = results
        .filter((r) => !r.registered)
        .map((r) => r.key)
        .join(',');
      if (missing)
        throw new GlPeriodError(
          'close_check_missing',
          `No close check is installed for ${missing}`,
          {
            keys: missing,
          },
        );
      const failed = results.filter((r) => !r.result.ok);
      if (failed.length > 0) {
        throw new GlPeriodError(
          'period_has_blockers',
          `${failed.length} close check(s) are not done`,
          { keys: failed.map((f) => f.key).join(',') },
        );
      }
    },
    async afterHardClose() {},
    async afterReopenApproved() {},
  };
}

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let h: PeriodsHarness;
let ownerPool: PeriodsHarness['ownerPool'];
let appPool: PeriodsHarness['appPool'];
let db: PeriodsHarness['db'];
let audit: PeriodsHarness['audit'];
let approvals: PeriodsHarness['approvals'];
let caller: PeriodsHarness['caller'];
let rolesOf: PeriodsHarness['rolesOf'];
let controller: GlPeriodsController;
let periodsService: GlPeriodsService;
const answers = new Map<PeriodCloseItemKey, CloseCheckResult>();

const as = (
  w: World,
  userId: string,
  role: RoleKey = 'finance',
  orgKind: 'staff' | 'customer' = 'staff',
) => h.as(w, userId, role, { orgKind });
const setBooks = (w: World, state: 'setup' | 'trial' | 'live', generation = 1) =>
  h.setBooks(w, state, generation);
const publishWorkflow = (w: World, spec: unknown = GL_PERIOD_REOPEN_WORKFLOW_SPEC, version = 1) =>
  h.publishWorkflow(w, spec, version);
const newWorld = (opts?: {
  onlyFinance1?: boolean;
  soloFounderOnly?: boolean;
  skipWorkflow?: boolean;
}) => h.newWorld(opts);
const decide = (
  w: World,
  userId: string,
  role: RoleKey,
  requestId: string,
  action: 'approve' | 'reject',
) => h.decide(w, userId, role, requestId, action);
const auditCount = (w: World, action: string, entityId?: string) =>
  h.auditCount(w, action, entityId);
const asSystem: PeriodsHarness['asSystem'] = (w, work) => h.asSystem(w, work);

async function createYear(_w: World, fiscalYear = '2082/83'): Promise<FiscalYearDto> {
  return controller.createYear(key(), { fiscalYear });
}

async function softCloseFirst(w: World, fiscalYear = '2082/83'): Promise<FiscalPeriodDto> {
  const created = await createYear(w, fiscalYear);
  const first = created.periods[0]!;
  return controller.softClose(first.id, key(), { expectedVersion: first.version });
}

function installChecks(registry: CloseCheckRegistry): void {
  for (const k of PERIOD_CLOSE_ITEM_KEYS) {
    registry.register({
      key: k,
      run: () => Promise.resolve(answers.get(k) ?? { ok: true, blockers: 0, detail: 'Done' }),
    });
  }
}

beforeAll(async () => {
  h = await createPeriodsHarness({ maxAppPool: 10, correlationId: 'gl-periods-test' });
  ({ ownerPool, appPool, db, audit, approvals, caller, rolesOf } = h);
  const events = new EventsService();
  const checks = new CloseCheckRegistry();
  installChecks(checks);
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
  moduleRef.get(GlPeriodsService).setCloseHook(registryOnlyHook(moduleRef.get(CloseCheckRegistry)));
  periodsService = moduleRef.get(GlPeriodsService);
  h.approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
  controller = moduleRef.get(GlPeriodsController);
}, 180_000);

afterEach(() => {
  answers.clear();
  vi.clearAllMocks();
});

afterAll(async () => {
  await h?.close();
});

describe('fiscal years', () => {
  it('returns strict contract DTOs from list, create, and period mutations', async () => {
    const w = await newWorld();
    const created = await createYear(w);
    expect(FiscalYearDtoSchema.parse(created)).toEqual(created);
    for (const period of created.periods)
      expect(FiscalPeriodDtoSchema.parse(period)).toEqual(period);

    const listed = await controller.listYears();
    expect(listed.map((year) => FiscalYearDtoSchema.parse(year))).toEqual(listed);
    await setBooks(w, 'live');

    const first = created.periods[0]!;
    const soft = await controller.softClose(first.id, key(), { expectedVersion: first.version });
    expect(FiscalPeriodDtoSchema.parse(soft)).toEqual(soft);
    const reopened = await controller.reopen(soft.id, key(), {
      expectedVersion: soft.version,
      reason: 'Strict response check',
    });
    expect(FiscalPeriodDtoSchema.parse(reopened)).toEqual(reopened);

    const resoft = await controller.softClose(reopened.id, key(), {
      expectedVersion: reopened.version,
    });
    expect(FiscalPeriodDtoSchema.parse(resoft)).toEqual(resoft);
    as(w, w.finance2!);
    const hard = await controller.hardClose(resoft.id, key(), { expectedVersion: resoft.version });
    expect(FiscalPeriodDtoSchema.parse(hard)).toEqual(hard);
    as(w, w.finance1);
    const requested = await controller.requestReopen(hard.id, key(), {
      expectedVersion: hard.version,
      reason: 'Strict reopen request check',
    });
    expect(FiscalPeriodDtoSchema.parse(requested)).toEqual(requested);

    const policy = await controller.getPolicy();
    expect(PeriodPolicyDtoSchema.parse(policy)).toEqual(policy);
    const updatedPolicy = await controller.setPolicy(key(), {
      expectedVersion: policy.version,
      lateDatePolicy: 'refuse',
    });
    expect(PeriodPolicyDtoSchema.parse(updatedPolicy)).toEqual(updatedPolicy);
  });

  it('creates a fiscal year with its 12 months and audits it', async () => {
    const w = await newWorld();
    const year = await createYear(w, '2082/83');
    expect(year.label).toBe('2082/83');
    expect(year.periods).toHaveLength(12);
    expect(year.periods[0]?.name).toBe('Shrawan 2082');
    expect(year.periods[11]?.name).toBe('Asar 2083');
    expect(year.periods.map((p) => ({ start: p.startDate, end: p.endDate }))).toEqual(
      bsPeriodsOf('2082/83').map((p) => ({ start: p.start, end: p.end })),
    );
    expect(await auditCount(w, 'gl.fiscal_year.created', year.id)).toBe(1);
  });

  it('refuses a year that exists or is not next to the others', async () => {
    const w = await newWorld();
    await createYear(w, '2082/83');
    const dup = await httpErrorOf(() => createYear(w, '2082/83'));
    expect(dup.getStatus()).toBe(409);
    expect(bodyOf(dup).code).toBe('fiscal_year_exists');

    const gap = await httpErrorOf(() => createYear(w, '2084/85'));
    expect(gap.getStatus()).toBe(422);
    expect(bodyOf(gap).code).toBe('fiscal_year_not_adjacent');

    const next = await createYear(w, '2083/84');
    const prev = await createYear(w, '2081/82');
    expect(next.label).toBe('2083/84');
    expect(prev.label).toBe('2081/82');
    const listed = await controller.listYears();
    expect(listed.map((y) => y.label)).toEqual(['2083/84', '2082/83', '2081/82']);
  });

  it('the list counts not posted events only once the books left setup', async () => {
    const w = await newWorld();
    const year = await createYear(w, '2082/83');
    const shrawan = year.periods[0]!;
    await asSystem(w, async (c) => {
      for (let i = 0; i < 2; i++) {
        await c.query(
          `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
           VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued', $4)`,
          [w.scope.tenantId, w.scope.organizationId, randomUUID(), shrawan.startDate],
        );
      }
    });

    expect((await controller.listYears())[0]?.periods.map((p) => p.notPosted)).toEqual(
      Array(12).fill(null),
    );

    await setBooks(w, 'trial');
    const afterTrial = (await controller.listYears())[0]?.periods;
    expect(afterTrial?.[0]?.notPosted).toBe(2);
    expect(afterTrial?.slice(1).every((p) => p.notPosted === 0)).toBe(true);

    as(w, w.finance1, 'finance', 'customer');
    const forbidden = await httpErrorOf(() => controller.listYears());
    expect(forbidden.getStatus()).toBe(403);
    expect(bodyOf(forbidden).reason).toBe('no_permission');
  });
});

describe('soft close and reopen', () => {
  it('soft close needs live books', async () => {
    const w = await newWorld();
    await setBooks(w, 'trial');
    const year = await createYear(w, '2082/83');
    const err = await httpErrorOf(() =>
      controller.softClose(year.periods[0]!.id, key(), { expectedVersion: 1 }),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('books_not_live');
  });

  it('soft closes, reopens with a reason, and refuses a reopen of an open month', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    expect(soft.status).toBe('soft_closed');
    expect(soft.softClosedAt).not.toBeNull();
    expect(soft.softClosedBy).toBe(w.finance1);

    const stale = await httpErrorOf(() =>
      controller.reopen(soft.id, key(), { expectedVersion: 1, reason: 'Oops' }),
    );
    expect(stale.getStatus()).toBe(409);
    expect(bodyOf(stale).code).toBe('conflict');

    const reopened = await controller.reopen(soft.id, key(), {
      expectedVersion: soft.version,
      reason: 'Missing bill',
    });
    expect(reopened.status).toBe('open');
    expect(reopened.softClosedAt).toBeNull();
    expect(reopened.softClosedBy).toBeNull();
    expect(reopened.lastReopenReason).toBe('Missing bill');
    const { rows: reopenAudits } = await ownerPool.query<{ meta: { reason?: string } }>(
      `SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND action = 'gl.period.reopened' AND entity_id = $2`,
      [w.scope.tenantId, soft.id],
    );
    expect(reopenAudits[0]?.meta).toEqual({ reason: 'Missing bill' });

    const invalid = await httpErrorOf(() =>
      controller.reopen(reopened.id, key(), { expectedVersion: reopened.version, reason: 'Again' }),
    );
    expect(invalid.getStatus()).toBe(409);
    expect(bodyOf(invalid).code).toBe('invalid_transition');
  });
});

describe('hard close', () => {
  it('hard close needs a soft-closed month and the earlier months hard closed', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const year = await createYear(w, '2082/83');
    const bhadra = await controller.softClose(year.periods[1]!.id, key(), {
      expectedVersion: year.periods[1]!.version,
    });
    as(w, w.finance2!);
    const err = await httpErrorOf(() =>
      controller.hardClose(bhadra.id, key(), { expectedVersion: bhadra.version }),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('period_earlier_open');
    expect(bodyOf(err).message).toBe('Hard close Shrawan 2082 first');
  });

  it('the soft closer may not hard close when another person may', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);

    const refused = await httpErrorOf(() =>
      controller.hardClose(soft.id, key(), {
        expectedVersion: soft.version,
        soleEligibleReason: 'Alone',
      }),
    );
    expect(refused.getStatus()).toBe(403);
    expect(bodyOf(refused).reason).toBe('separation_of_duties');

    as(w, w.finance2!);
    const closed = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });
    expect(closed.status).toBe('hard_closed');
    expect(closed.hardClosedBy).toBe(w.finance2);
  });

  it('the only person who may close needs a reason', async () => {
    // Only finance1 holds gl.period.close (remove founder/other finance from role_permissions for this test, or
    // create an entity whose only member with gl.period.close is finance1).
    const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
    const scope = { tenantId, organizationId };
    const finance1 = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] }))
      .userId;
    const sales = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['sales'] }))
      .userId;
    const w: World = { scope, idpOrgId, finance1, finance2: null, founder: sales };
    await setBooks(w, 'live');
    as(w, finance1, 'finance');
    const soft = await softCloseFirst(w);

    const missingReason = await httpErrorOf(() =>
      controller.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(missingReason.getStatus()).toBe(422);
    expect(bodyOf(missingReason).code).toBe('sole_eligible_reason_required');

    const closed = await controller.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
      soleEligibleReason: 'Only Finance staff on duty',
    });
    expect(closed.status).toBe('hard_closed');
    const { rows: audits } = await ownerPool.query<{ meta: { soleEligibleReason?: string } }>(
      `SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND action = 'gl.period.hard_closed' AND entity_id = $2`,
      [w.scope.tenantId, soft.id],
    );
    expect(audits[0]?.meta).toEqual({ soleEligibleReason: 'Only Finance staff on duty' });
  });

  it('a failing close check blocks the hard close and names its key', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    answers.set('ar_tie_out', { ok: false, blockers: 2, detail: 'x' });

    as(w, w.finance2!);
    const err = await httpErrorOf(() =>
      controller.hardClose(soft.id, key(), { expectedVersion: soft.version }),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('period_has_blockers');
    expect(bodyOf(err).details).toEqual({ keys: 'ar_tie_out' });
  });

  it('a hard close publishes fiscal_period.closed in the same transaction', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    as(w, w.finance2!);
    const closed = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });

    const { rows } = await ownerPool.query<{ type: string; payload: unknown }>(
      `SELECT type, payload FROM app.domain_events WHERE tenant_id = $1 AND entity_id = $2`,
      [w.scope.tenantId, closed.id],
    );
    expect(rows).toEqual([
      {
        type: 'fiscal_period.closed',
        payload: { periodId: closed.id, name: closed.name, endDate: closed.endDate },
      },
    ]);
  });
});

describe('reopen through approval', () => {
  it('asks the Founder to reopen a hard-closed month and reopens it to soft closed when approved', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    as(w, w.finance2!);
    const hard = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });

    as(w, w.finance1);
    const requested = await controller.requestReopen(hard.id, key(), {
      expectedVersion: hard.version,
      reason: 'Late supplier invoice',
    });
    expect(requested.status).toBe('hard_closed');
    expect(requested.reopenRequestId).not.toBeNull();

    await decide(w, w.founder, 'founder', requested.reopenRequestId!, 'approve');
    const listed = (await controller.listYears())[0]!.periods[0]!;
    expect(listed.status).toBe('soft_closed');
    expect(listed.hardClosedAt).toBeNull();
    expect(listed.hardClosedBy).toBeNull();
    expect(listed.softClosedBy).toBe(w.finance1);
    expect(await auditCount(w, 'gl.period.reopen_approved', hard.id)).toBe(1);
  });

  it('refuses a second request while one waits, and allows a new one after a rejection', async () => {
    const w = await newWorld();
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    as(w, w.finance2!);
    const hard = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });

    as(w, w.finance1);
    const first = await controller.requestReopen(hard.id, key(), {
      expectedVersion: hard.version,
      reason: 'First reason',
    });
    const second = await httpErrorOf(() =>
      controller.requestReopen(hard.id, key(), {
        expectedVersion: first.version,
        reason: 'Second reason',
      }),
    );
    expect(second.getStatus()).toBe(409);
    expect(bodyOf(second).code).toBe('reopen_already_requested');

    await decide(w, w.founder, 'founder', first.reopenRequestId!, 'reject');
    as(w, w.finance1);
    const retried = await controller.requestReopen(hard.id, key(), {
      expectedVersion: first.version,
      reason: 'Updated reason',
    });
    expect(retried.reopenRequestId).not.toBeNull();
    expect(retried.reopenRequestId).not.toBe(first.reopenRequestId);
  });

  it('fails closed on a custom workflow without Founder approval and clears stale request links across close cycles', async () => {
    const w = await newWorld({ skipWorkflow: true });
    await publishWorkflow(w, {
      documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
      steps: [{ id: 'fin', kind: 'role', role: 'finance', reason: 'Finance only' }],
      rules: [],
      distinctApprovers: true,
    });
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    as(w, w.finance2!);
    const hard = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });

    as(w, w.finance1);
    const bad = await httpErrorOf(() =>
      controller.requestReopen(hard.id, key(), { expectedVersion: hard.version, reason: 'Try' }),
    );
    expect(bad.getStatus()).toBe(409);
    expect(bodyOf(bad).code).toBe('workflow_incompatible');
    const { rows: stranded } = await ownerPool.query(
      `SELECT 1 FROM app.approval_requests WHERE tenant_id = $1 AND document_id = $2`,
      [w.scope.tenantId, hard.id],
    );
    expect(stranded).toHaveLength(0);

    // Publish a valid Founder-including workflow (v2), request + approve, then hard close again -> clears reopenRequestId.
    await publishWorkflow(w, GL_PERIOD_REOPEN_WORKFLOW_SPEC, 2);
    as(w, w.finance1);
    const req1 = await controller.requestReopen(hard.id, key(), {
      expectedVersion: hard.version,
      reason: 'Valid request',
    });
    await decide(w, w.founder, 'founder', req1.reopenRequestId!, 'approve');

    const softAgain = (await controller.listYears())[0]!.periods[0]!;
    as(w, w.finance2!);
    const hardAgain = await controller.hardClose(softAgain.id, key(), {
      expectedVersion: softAgain.version,
    });
    expect(hardAgain.reopenRequestId).toBeNull();

    // A stale callback from cycle 1 is refused and leaves cycle 2 hard closed.
    await asSystem(w, async () => {
      // Nothing to mutate; test service directly inside a transaction.
    });
    const staleErr = await httpErrorOf(() =>
      ownerPool.connect().then(async (client) => {
        try {
          await client.query('BEGIN');
          await client.query(
            `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                    set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'test', true),
                    set_config('bos.correlation_id', 'test', true)`,
            [w.scope.tenantId, w.scope.organizationId],
          );
          await periodsService.approveReopen(drizzle(client) as never, hardAgain.id, {
            requestId: req1.reopenRequestId!,
            snapshot: { periodId: hardAgain.id, hardClosedAt: hard.hardClosedAt },
          });
          await client.query('COMMIT');
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
      }),
    );
    expect(staleErr.getStatus()).toBe(409);
    expect((await controller.listYears())[0]!.periods[0]!.status).toBe('hard_closed');
  });

  it('exempts a sole present Founder on reopen request and rechecks R-91 at decision time', async () => {
    const solo = await newWorld({ soloFounderOnly: true });
    await setBooks(solo, 'live');
    const soft = await softCloseFirst(solo);
    const hard = await controller.hardClose(soft.id, key(), {
      expectedVersion: soft.version,
      soleEligibleReason: 'Only member in entity',
    });
    const req1 = await controller.requestReopen(hard.id, key(), {
      expectedVersion: hard.version,
      reason: 'Solo reopen',
    });
    await decide(solo, solo.founder, 'founder', req1.reopenRequestId!, 'approve');
    expect((await controller.listYears())[0]!.periods[0]!.status).toBe('soft_closed');

    // Re-hard-close, request again while solo, then a second member joins before decision -> R-91 refuses Founder.
    const afterApprove = (await controller.listYears())[0]!.periods[0]!;
    const hard2 = await controller.hardClose(afterApprove.id, key(), {
      expectedVersion: afterApprove.version,
      soleEligibleReason: 'Still solo at close',
    });
    const req2 = await controller.requestReopen(hard2.id, key(), {
      expectedVersion: hard2.version,
      reason: 'Before second member joins',
    });
    await withTx(db, solo.scope, systemActor('gl-periods-test'), (tx) =>
      new SettingsService(db).set(tx, 'approvals.enforce_same_person_block', false),
    );
    await createStaffUser(appPool, {
      ...solo.scope,
      idpOrgId: solo.idpOrgId,
      roleKeys: ['accountant'],
    });
    const lapsed = await httpErrorOf(() =>
      decide(solo, solo.founder, 'founder', req2.reopenRequestId!, 'approve'),
    );
    expect(lapsed.getStatus()).toBe(403);
  });

  it.each([null, GL_PERIOD_REOPEN_DOCUMENT_TYPE])(
    'requires the direct Founder decision after an intermediate custom step (delegation scope: %s)',
    async (documentType) => {
      const w = await newWorld();
      await publishWorkflow(
        w,
        {
          documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
          steps: [
            { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance review' },
            { id: 'founder', kind: 'role', role: 'founder', reason: 'Founder approval' },
          ],
          rules: [],
          distinctApprovers: true,
          sla: {
            remindAfterHours: 24,
            escalateAfterHours: 72,
            escalateTo: { role: 'founder' },
          },
        },
        2,
      );
      await setBooks(w, 'live');
      const soft = await softCloseFirst(w);
      as(w, w.finance2!);
      const hard = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });
      const delegateUser = (
        await createStaffUser(appPool, {
          ...w.scope,
          idpOrgId: w.idpOrgId,
          roleKeys: ['finance'],
        })
      ).userId;
      rolesOf.get(w.scope.tenantId)!.finance!.push(delegateUser);
      const requested = await controller.requestReopen(hard.id, key(), {
        expectedVersion: hard.version,
        reason: 'Custom workflow',
      });
      await decide(w, w.finance1, 'finance', requested.reopenRequestId!, 'approve');

      as(w, w.founder, 'founder');
      const admin = new ApprovalsAdminService(db, audit, caller, () => new Date());
      await admin.createDelegation({
        fromUserId: w.founder,
        toUserId: delegateUser,
        startsAt: new Date(Date.now() - 60_000),
        endsAt: new Date(Date.now() + 60_000),
        documentType,
        reason: 'Coverage',
      });
      as(w, delegateUser, 'finance');
      const delegateInbox = await approvals.inboxPage({
        documentType: [GL_PERIOD_REOPEN_DOCUMENT_TYPE],
      });
      expect(delegateInbox.items.map((item) => item.requestId)).not.toContain(
        requested.reopenRequestId,
      );
      await expect(
        decide(w, delegateUser, 'finance', requested.reopenRequestId!, 'approve'),
      ).rejects.toMatchObject({ status: 403 });
      await decide(w, w.founder, 'founder', requested.reopenRequestId!, 'approve');
      expect((await controller.listYears())[0]!.periods[0]!.status).toBe('soft_closed');
    },
  );

  it('refuses a two-Founder-step reopen when only a non-Founder delegate is available for the second step', async () => {
    const w = await newWorld();
    await publishWorkflow(
      w,
      {
        documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
        steps: [
          { id: 'founder1', kind: 'role', role: 'founder', reason: 'First Founder' },
          { id: 'founder2', kind: 'role', role: 'founder', reason: 'Second Founder' },
        ],
        rules: [],
        distinctApprovers: true,
        sla: {
          remindAfterHours: 24,
          escalateAfterHours: 72,
          escalateTo: { role: 'founder' },
        },
      },
      2,
    );
    await setBooks(w, 'live');
    const soft = await softCloseFirst(w);
    as(w, w.finance2!);
    const hard = await controller.hardClose(soft.id, key(), { expectedVersion: soft.version });
    const delegateUser = (
      await createStaffUser(appPool, {
        ...w.scope,
        idpOrgId: w.idpOrgId,
        roleKeys: ['finance'],
      })
    ).userId;
    rolesOf.get(w.scope.tenantId)!.finance!.push(delegateUser);

    as(w, w.founder, 'founder');
    const admin = new ApprovalsAdminService(db, audit, caller, () => new Date());
    await admin.createDelegation({
      fromUserId: w.founder,
      toUserId: delegateUser,
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 60_000),
      documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
      reason: 'Coverage',
    });

    as(w, w.finance1);
    const err = await httpErrorOf(() =>
      controller.requestReopen(hard.id, key(), {
        expectedVersion: hard.version,
        reason: 'Needs two Founders',
      }),
    );
    expect(err.getStatus()).toBe(422);
    expect(bodyOf(err).code).toBe('NO_ELIGIBLE_APPROVER');
  });
});

describe('late date setting', () => {
  it('reads the default, writes the setting with a version, and audits it', async () => {
    const w = await newWorld();
    expect(await controller.getPolicy()).toEqual({
      lateDatePolicy: 'first_open_period',
      version: 1,
    });
    const updated = await controller.setPolicy(key(), {
      expectedVersion: 1,
      lateDatePolicy: 'refuse',
    });
    expect(updated).toEqual({ lateDatePolicy: 'refuse', version: 2 });

    const stale = await httpErrorOf(() =>
      controller.setPolicy(key(), { expectedVersion: 1, lateDatePolicy: 'first_open_period' }),
    );
    expect(stale.getStatus()).toBe(409);
    expect(bodyOf(stale).code).toBe('conflict');
    expect(await auditCount(w, 'gl.books.settings_changed', w.scope.organizationId)).toBe(1);
  });
});
