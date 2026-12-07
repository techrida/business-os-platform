// Integration test of LeaveConfigService on a real Postgres (P7 unit H11, tests W1 to W6): the shipped types, created
// and confirmed types, dated rules that end the open earlier rule, activation and confirmation.
// Real: migrations, bos_app queries, the leave services. Faked: the caller and the clock (test/harness.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/leave/leave-config.integration.test.ts
import 'reflect-metadata';

import { LeaveTypeDtoSchema } from '@bos/contracts';
import { leaveTypePolicies } from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import {
  HR,
  createEntity,
  createLeaveWorld,
  inTx,
  monthlyRule,
  seedDefaultTypes,
  typeIdOf,
  type LeaveWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** The test database with a bos_app pool for the services and a no-RLS pool for seeding. */
async function openWorld(): Promise<LeaveWorld<Pool>> {
  const testDb = await createTestDatabase();
  const appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  const seedPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  return createLeaveWorld({
    testDb,
    appPool,
    seedPool,
    db: drizzle({ client: appPool }),
    seedDb: drizzle({ client: seedPool }),
  });
}

let world: LeaveWorld<Pool>;

beforeAll(async () => {
  world = await openWorld();
  await seedDefaultTypes(world, world.scopeA1);
});

beforeEach(() => {
  world.current.scope = world.scopeA1;
  world.current.userId = world.userU1;
  world.current.grants = HR;
});

afterAll(async () => {
  await world?.close();
});

describe('LeaveConfigService', () => {
  it('W1 ensureDefaultLeaveTypes adds the nine types once', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    await inTx(world, scope, (tx) => world.config.ensureDefaultLeaveTypes(tx, scope));
    await inTx(world, scope, (tx) => world.config.ensureDefaultLeaveTypes(tx, scope));
    const { rows } = await world.seedPool.query<{ key: string; status: string }>(
      'SELECT key, status FROM app.leave_types WHERE tenant_id = $1 AND organization_id = $2',
      [scope.tenantId, scope.organizationId],
    );
    expect(rows).toHaveLength(9);
    expect(rows.every((r) => r.status === 'draft')).toBe(true);
  });

  it('W2 a created type is confirmed; a key is taken once per entity', async () => {
    const body = { key: 'study', name: 'Study leave', paid: true, sensitive: false };
    const created = await world.config.createType(body);
    expect(() => LeaveTypeDtoSchema.parse(created)).not.toThrow();
    expect(created).toMatchObject({ confirmed: true, status: 'draft', policyInForce: null });
    await expect(world.config.createType(body)).rejects.toMatchObject({
      status: 409,
      response: { code: 'leave_type_key_taken' },
    });
    world.current.scope = world.scopeA2;
    expect((await world.config.createType(body)).key).toBe('study');
  });

  it('W3 saving or confirming a shipped type sets confirmed', async () => {
    const id = await typeIdOf(world, world.scopeA1, 'sick');
    expect((await world.config.getType(id)).confirmed).toBe(false);
    const saved = await world.config.updateType(id, { expectedVersion: 1, type: {} });
    expect(saved).toMatchObject({ confirmed: true, confirmedBy: world.userU1, version: 2 });
  });

  describe('rules of annual leave', () => {
    let typeId = '';
    let secondPolicyId = '';

    it('W4 a rule ends the open earlier rule and starts unconfirmed', async () => {
      typeId = await typeIdOf(world, world.scopeA1, 'annual');
      const start = await world.config.getType(typeId);
      const first = await world.config.addPolicy(typeId, {
        expectedVersion: start.version,
        policy: monthlyRule('1.50', '2026-01-01'),
      });
      const second = await world.config.addPolicy(typeId, {
        expectedVersion: first.version,
        policy: monthlyRule('1.75', '2026-07-17'),
      });
      expect(second.policies.map((p) => [p.effectiveFrom, p.effectiveTo])).toEqual([
        ['2026-07-17', null],
        ['2026-01-01', '2026-07-16'],
      ]);
      expect(second.policies[0]).toMatchObject({ confirmed: false, accrualDays: '1.75' });
      expect(second.policyInForce?.id).toBe(second.policies[0]?.id);
      secondPolicyId = second.policies[0]!.id;
      await expect(
        world.config.addPolicy(typeId, {
          expectedVersion: second.version,
          policy: monthlyRule('1.00', '2026-03-01', { effectiveTo: '2026-03-31' }),
        }),
      ).rejects.toMatchObject({ status: 409, response: { code: 'assignment_overlap' } });
    });

    it('W6 confirming a rule marks it and bumps the type', async () => {
      const before = await world.config.getType(typeId);
      const confirmed = await world.config.confirmPolicy(typeId, secondPolicyId, {
        expectedVersion: before.version,
      });
      expect(confirmed.policyInForce).toMatchObject({
        id: secondPolicyId,
        confirmed: true,
        confirmedBy: world.userU1,
      });
      expect(confirmed.version).toBe(before.version + 1);
      await expect(
        world.config.confirmPolicy(typeId, secondPolicyId, { expectedVersion: before.version }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  it('W5 activate needs a usable rule in force today', async () => {
    const id = await typeIdOf(world, world.scopeA1, 'casual');
    const version = async () => (await world.config.getType(id)).version;
    await expect(
      world.config.activate(id, { expectedVersion: await version() }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'leave_policy_missing' },
    });

    // A rule that earns days without saying how many, written past the API's own check.
    await withTx(world.seedDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.insert(leaveTypePolicies).values({
        ...world.scopeA1,
        leaveTypeId: id,
        effectiveFrom: '2026-01-01',
        accrualMethod: 'monthly',
        accrualDays: null,
        createdBy: world.userU1,
      });
    });
    await expect(
      world.config.activate(id, { expectedVersion: await version() }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'leave_policy_missing' },
    });

    await world.config.addPolicy(id, {
      expectedVersion: await version(),
      policy: monthlyRule('1.00', '2026-12-01'),
    });
    const active = await world.config.activate(id, { expectedVersion: await version() });
    expect(active.status).toBe('active');
    const retired = await world.config.retire(id, { expectedVersion: active.version });
    expect(retired.status).toBe('retired');
    await expect(
      world.config.retire(id, { expectedVersion: retired.version }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'conflict' },
    });
  });
});
