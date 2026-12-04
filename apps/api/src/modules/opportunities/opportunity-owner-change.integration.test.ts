// F1-Q51: an opportunity's owner can be changed under the same assignment rule as a lead's owner (D38/D50, the
// entity's stored rule for opportunities); the old owner's open follow-ups on the deal move with it (D45); the change
// is audited, the new owner is told (`crm.assigned`), and the deal's department follows the new owner (D55-4).
// Real: migrations, triggers, RoleCache, the assignment rule, AuditService, NotifyService's outbox.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ASSIGNMENT_DENY_MESSAGES, OpportunityDtoSchema } from '@bos/contracts';
import { activities, opportunities } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { systemActor, withTx } from '../../platform/db/tx';
import { ActivitiesService } from '../activities/activities.service';
import { startHarness, type Harness } from '../leads/test/harness';
import type { OpportunitiesCaller } from './opportunities.caller';
import { OpportunityOwnerChangeService } from './opportunity-owner-change.service';
import { OpportunityOwnersService } from './opportunity-owners.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let service: OpportunityOwnerChangeService;
let activitiesService: ActivitiesService;
let owners: OpportunityOwnersService;
let customerId: string;
let salesDept: string;
let otherSalesDept: string;
let salesStaff: string;
let salesPeer: string;
let salesManager: string;
let elsewhere: string;
let accountant: string;
let management: string;
let seq = 0;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  const caller = h.caller as unknown as OpportunitiesCaller;
  service = new OpportunityOwnerChangeService(
    h.db,
    caller,
    h.authz as unknown as AuthzService,
    new AuditService(h.db),
    h.notify,
    h.roleCache,
  );
  owners = new OpportunityOwnersService(h.db, caller, h.roleCache);
  activitiesService = new ActivitiesService(
    h.db,
    h.authz as unknown as AuthzService,
    new AuditService(h.db),
    h.caller,
    h.roleCache,
    h.notify,
  );
  salesDept = await h.department('Sales OC');
  otherSalesDept = await h.department('Sales OC North');
  const sales = { roles: ['sales'] as const, departmentId: salesDept };
  salesStaff = await h.member({ ...sales, displayName: 'Sam Staff' });
  salesPeer = await h.member({ ...sales, displayName: 'Pia Peer' });
  salesManager = await h.member({ ...sales, level: 'manager', displayName: 'Mina Manager' });
  elsewhere = await h.member({
    roles: ['sales'],
    departmentId: otherSalesDept,
    displayName: 'Nara North',
  });
  // Readers of every deal who never write one (Accountant after 0123, Management by default).
  accountant = await h.member({ roles: ['accountant'], displayName: 'Ana Accountant' });
  management = await h.member({ roles: ['management'], displayName: 'Mo Management' });
  customerId = await h.seedCustomer(salesStaff);
});

afterAll(async () => {
  await h?.stop();
});

async function seedDeal(ownerUserId: string, stage: 'negotiation' | 'lost' = 'negotiation') {
  seq += 1;
  const id = randomUUID();
  await withTx(h.db, h.scopeA, systemActor('test'), (tx) =>
    tx.insert(opportunities).values({
      id,
      tenantId: h.tenantId,
      organizationId: h.scopeA.organizationId,
      number: `DEAL-OC-${String(seq).padStart(4, '0')}`,
      name: `Owner change deal ${seq}`,
      customerId,
      ownerUserId,
      stage,
      ...(stage === 'lost' ? { stageReason: 'Price', stageNote: 'Went elsewhere' } : {}),
      value: '125000.00',
      currency: 'NPR',
    }),
  );
  return id;
}

async function plan(
  opportunityId: string,
  assigneeUserId: string | null,
  done?: 'completed' | 'cancelled',
) {
  const now = new Date();
  const [row] = await withTx(h.db, h.scopeA, systemActor('test'), (tx) =>
    tx
      .insert(activities)
      .values({
        ...h.scopeA,
        kind: 'call',
        subject: 'Follow up on the deal',
        opportunityId,
        dueAt: new Date(Date.now() + 86_400_000),
        assigneeUserId,
        createdByUserId: salesStaff,
        completedAt: done === 'completed' ? now : null,
        cancelledAt: done === 'cancelled' ? now : null,
      })
      .returning(),
  );
  return row!;
}

const dealRow = async (id: string) =>
  (await h.db.select().from(opportunities).where(eq(opportunities.id, id)))[0]!;
const activityRow = async (id: string) =>
  (await h.db.select().from(activities).where(eq(activities.id, id)))[0]!;

async function refusal(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    return (error.getResponse() as { details?: { assignmentReason?: string } }).details
      ?.assignmentReason;
  }
  throw new Error('expected a 400');
}

async function assignedNotices(opportunityId: string) {
  const { rows } = await h.ownerPool.query(
    `SELECT to_user_id, body_text FROM app.outbox
      WHERE tenant_id = $1 AND template = 'crm.assigned' AND dedupe_key LIKE $2`,
    [h.tenantId, `crm.assigned:opportunity:${opportunityId}:%`],
  );
  return rows as { to_user_id: string; body_text: string }[];
}

describe('PATCH /v1/opportunities/:id/owner (F1-Q51)', () => {
  it('hands the deal to a peer: owner, department, follow-ups, audit and notice', async () => {
    const id = await seedDeal(salesStaff);
    expect((await dealRow(id)).departmentId).toBe(salesDept);
    const mine = await plan(id, salesStaff);
    const theirs = await plan(id, salesManager);
    const unassigned = await plan(id, null);
    const completed = await plan(id, salesStaff, 'completed');

    await h.actAs(salesStaff);
    const dto = OpportunityDtoSchema.parse(
      await service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 1 }),
    );
    expect(dto).toMatchObject({ ownerUserId: salesPeer, ownerName: 'Pia Peer', version: 2 });

    const after = await dealRow(id);
    expect(after.ownerUserId).toBe(salesPeer);
    expect(after.departmentId).toBe(salesDept);

    expect((await activityRow(mine.id)).assigneeUserId).toBe(salesPeer);
    expect((await activityRow(mine.id)).version).toBe(mine.version + 1);
    expect((await activityRow(theirs.id)).assigneeUserId).toBe(salesManager);
    expect((await activityRow(unassigned.id)).assigneeUserId).toBeNull();
    expect((await activityRow(completed.id)).assigneeUserId).toBe(salesStaff);

    expect((await h.auditOf(id)).map((e) => e.action)).toContain('opportunity.owner_changed');
    const { rows } = await h.ownerPool.query(
      `SELECT entity_id, before, after, meta FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'activity.reassigned' AND meta ->> 'opportunityId' = $2`,
      [h.tenantId, id],
    );
    expect(rows).toEqual([
      {
        entity_id: mine.id,
        before: { assigneeUserId: salesStaff },
        after: { assigneeUserId: salesPeer },
        meta: { reason: 'opportunity_owner_changed', opportunityId: id },
      },
    ]);

    const notices = await assignedNotices(id);
    expect(notices.map((n) => n.to_user_id)).toEqual([salesPeer]);
    expect(notices[0]!.body_text).toContain('Sam Staff assigned the opportunity');
  });

  it('follows the new owner into another department when a manager hands it over', async () => {
    const id = await seedDeal(salesStaff);
    h.as('boss', 'founder');
    await service.changeOwner(id, { ownerUserId: elsewhere, expectedVersion: 1 });
    expect(await dealRow(id)).toMatchObject({
      ownerUserId: elsewhere,
      departmentId: otherSalesDept,
    });
  });

  it('refuses whom the assignment rule refuses, with the rule code, and changes nothing', async () => {
    const id = await seedDeal(salesStaff);
    const mine = await plan(id, salesStaff);
    await h.actAs(salesStaff);
    expect(
      await refusal(() =>
        service.changeOwner(id, { ownerUserId: salesManager, expectedVersion: 1 }),
      ),
    ).toBe('upward');
    try {
      await service.changeOwner(id, { ownerUserId: salesManager, expectedVersion: 1 });
    } catch (error) {
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: `ownerUserId ${ASSIGNMENT_DENY_MESSAGES.upward}`,
      });
    }
    expect(
      await refusal(() => service.changeOwner(id, { ownerUserId: elsewhere, expectedVersion: 1 })),
    ).toBeDefined();
    expect((await dealRow(id)).ownerUserId).toBe(salesStaff);
    expect((await activityRow(mine.id)).assigneeUserId).toBe(salesStaff);
    expect(await assignedNotices(id)).toEqual([]);
  });

  it('answers 404 outside the write scope, 409 on a stale version, 400 on a closed deal or the same owner', async () => {
    const id = await seedDeal(salesStaff);
    await h.actAs(salesPeer);
    await expect(
      service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await h.actAs(salesStaff);
    await expect(
      service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 7 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.changeOwner(id, { ownerUserId: salesStaff, expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const lost = await seedDeal(salesStaff, 'lost');
    await expect(
      service.changeOwner(lost, { ownerUserId: salesPeer, expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    h.as('viewer', 'finance');
    await expect(
      service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('offers in the owner select exactly the people the change accepts', async () => {
    await h.actAs(salesStaff);
    const offered = (await owners.owners()).map((o) => o.userId);
    expect(offered).toContain(salesPeer);
    expect(offered).toContain(salesStaff);
    expect(offered).not.toContain(salesManager);
    expect(offered).not.toContain(elsewhere);
    expect((await owners.owners()).every((o) => o.email === '')).toBe(true);
  });

  it('never makes a read-only role the owner, the leads rule (F1-Q51), but still lists them for follow-ups', async () => {
    const id = await seedDeal(salesStaff);
    const mine = await plan(id, salesStaff);
    h.as('boss', 'founder');
    for (const reader of [accountant, management]) {
      expect(
        await refusal(() => service.changeOwner(id, { ownerUserId: reader, expectedVersion: 1 })),
      ).toBe('cannot_read_subject');
    }
    expect(await dealRow(id)).toMatchObject({ ownerUserId: salesStaff, version: 1 });
    expect((await activityRow(mine.id)).assigneeUserId).toBe(salesStaff);
    expect(await assignedNotices(id)).toEqual([]);

    const offered = (await owners.owners()).map((o) => o.userId);
    expect(offered).toContain(salesPeer);
    expect(offered).not.toContain(accountant);
    expect(offered).not.toContain(management);
    // A follow-up on the deal only needs its read, so the assignee choices keep them.
    const assignees = (await owners.followUpAssignees()).map((o) => o.userId);
    expect(assignees).toEqual(expect.arrayContaining([salesPeer, accountant, management]));
  });
});

describe('D45: a follow-up planned on a deal while it changes owner', () => {
  const followUp = (opportunityId: string) => ({
    kind: 'call' as const,
    subject: 'Call back',
    opportunityId,
    dueAt: '2030-01-01T09:00:00.000Z',
  });

  it('goes to the new owner when planned after the hand-over', async () => {
    const id = await seedDeal(salesStaff);
    h.as('boss', 'founder');
    await service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 1 });
    expect((await activitiesService.create(followUp(id))).assigneeUserId).toBe(salesPeer);
  });

  it('waits for the hand-over in flight and goes to the new owner, never to the old one unmoved', async () => {
    const id = await seedDeal(salesStaff);
    // One acting user for both calls: the harness caller is process-wide.
    h.as('boss', 'founder');

    // The hand-over stops inside its transaction, after it locked the deal, changed the owner and moved the old
    // owner's follow-ups: its notice to the new owner is the last thing before the commit.
    let markHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      markHeld = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const notifyUser = h.notify.notifyUser.bind(h.notify);
    const spy = vi.spyOn(h.notify, 'notifyUser').mockImplementationOnce(async (...args) => {
      markHeld();
      await released;
      return notifyUser(...args);
    });
    // Settled before the test ends even when an assertion fails, so nothing runs on after the pool closes.
    const pending: Promise<unknown>[] = [];
    try {
      const transfer = service.changeOwner(id, { ownerUserId: salesPeer, expectedVersion: 1 });
      pending.push(transfer);
      await Promise.race([
        held,
        transfer.then(() => {
          throw new Error('the hand-over committed without telling the new owner');
        }),
      ]);
      let settled = false;
      const creating = activitiesService.create(followUp(id)).finally(() => {
        settled = true;
      });
      pending.push(creating);
      try {
        // Wait for a signal, not a clock: either the follow-up's statement is blocked on a lock, or it finished.
        // The lock is named from pg_locks, not from pg_stat_activity's query text: that view copies each session's
        // query once per transaction but reads its wait live, so it can pair withTx's previous statement with the
        // new wait (lead-convert.integration.test.ts failed that way in CI run 47387197137).
        let blocked: { locktype: string; audit_chain: boolean } | undefined;
        while (blocked === undefined && !settled) {
          const { rows } = await h.appPool.query(
            `SELECT l.locktype,
                    l.locktype = 'advisory' AND l.objsubid = 1
                      AND l.classid = ((k.key >> 32) & 4294967295)::oid
                      AND l.objid = (k.key & 4294967295)::oid AS audit_chain
               FROM pg_locks l
               JOIN pg_stat_activity a ON a.pid = l.pid
              CROSS JOIN (SELECT hashtextextended('audit.chain:' || $1::uuid::text, 0) AS key) k
              WHERE NOT l.granted AND a.datname = current_database()`,
            [h.scopeA.tenantId],
          );
          blocked = (rows as { locktype: string; audit_chain: boolean }[])[0];
          if (blocked === undefined) await new Promise((resolve) => setImmediate(resolve));
        }
        expect(settled, 'the follow-up did not wait for the hand-over').toBe(false);
        // It waits for the tenant audit lock withTx takes first (the hand-over holds it), before it reads the deal
        // and chooses the assignee, not later at the insert.
        expect(blocked).toEqual({ locktype: 'advisory', audit_chain: true });
      } finally {
        release();
      }
      expect((await transfer).ownerUserId).toBe(salesPeer);
      expect((await creating).assigneeUserId).toBe(salesPeer);
    } finally {
      release();
      await Promise.allSettled(pending);
      spy.mockRestore();
    }
  });
});
