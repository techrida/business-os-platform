import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { approvalRequests, createStaffUser, fxRateCorrections, fxRates, openItems } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { UserDirectory } from '../../platform/authz/user-directory';
import { AuditService } from '../../platform/audit/audit.service';
import type { Actor, TxScope } from '../../platform/db/tx';
import { systemActor, withTx } from '../../platform/db/tx';
import { MoneyService } from '../../platform/settings/money.service';
import { ApprovalsAdminService } from '../approvals/admin.service';
import { ApprovalsService } from '../approvals/requests.service';
import { SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import type { FxCaller, FxCallerInfo } from './fx.caller';
import { FxRateCorrectionsService } from './fx-rate-corrections.service';
import { FxRateCorrectionSubject } from './fx-rate-correction.subject';
import { FX_RATE_CORRECTION_DOCUMENT_TYPE, FX_RATE_CORRECTION_WORKFLOW_SPEC } from './fx-rules';
import { createLoaderHarness, type LoaderHarness, type World } from '../gl/loaders/test/harness';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });

const RATE_DATE = '2026-12-14';

let h: LoaderHarness;
let world: World;
let callerState: FxCallerInfo | null = null;
let corrections: FxRateCorrectionsService;
let approvals: ApprovalsService;
let money: MoneyService;
const caller: FxCaller = {
  current: () => {
    if (!callerState) throw new Error('FX caller is not configured');
    return callerState;
  },
};

function principalFor(scope: TxScope, idpOrgId: string, userId: string, role: RoleKey): Principal {
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
  return {
    userId,
    zitadelUserId: `fx-test-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants,
  };
}

function actAs(actor: Actor, role: RoleKey) {
  callerState = {
    scope: world.scope,
    actor,
    principal: principalFor(world.scope, world.idpOrgId, actor.id, role),
  };
}

async function rate(day: string, value: string) {
  return withTx(h.db, world.scope, systemActor('fx-correction-test'), async (tx) => {
    const [row] = await tx
      .insert(fxRates)
      .values({
        tenantId: world.scope.tenantId,
        currency: 'USD',
        rateNpr: value,
        source: 'manual',
        rateDate: day,
        enteredBy: world.user.id,
      })
      .returning();
    if (!row) throw new Error('FX rate insert returned no row');
    return row;
  });
}

async function approvalFor(correctionId: string) {
  return withTx(h.db, world.scope, systemActor('fx-correction-test'), async (tx) => {
    const [row] = await tx
      .select({
        id: approvalRequests.id,
        version: approvalRequests.version,
        facts: approvalRequests.facts,
      })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.tenantId, world.scope.tenantId),
          eq(approvalRequests.organizationId, world.scope.organizationId),
          eq(approvalRequests.documentId, correctionId),
        ),
      );
    if (!row) throw new Error(`approval request missing for correction ${correctionId}`);
    return row;
  });
}

async function decide(correctionId: string, action: 'approve' | 'reject') {
  const request = await approvalFor(correctionId);
  actAs(
    { kind: 'user', id: world.verifierUserId, correlationId: `fx-verifier:${randomUUID()}` },
    'finance',
  );
  try {
    await approvals.act(
      request.id,
      {
        action,
        expectedVersion: request.version,
        ...(action === 'reject' ? { comment: 'The correction needs another review' } : {}),
      },
      randomUUID(),
    );
  } finally {
    actAs(world.user, 'finance');
  }
}

async function insertRateCorrectionInOtherTenant() {
  const other = await h.newWorld();
  const [otherRate] = await withTx(
    h.db,
    other.scope,
    systemActor('fx-correction-test'),
    async (tx) =>
      tx
        .insert(fxRates)
        .values({
          tenantId: other.scope.tenantId,
          currency: 'USD',
          rateNpr: '133',
          source: 'manual',
          rateDate: RATE_DATE,
          enteredBy: other.user.id,
        })
        .returning({ id: fxRates.id }),
  );
  if (!otherRate) throw new Error('other tenant rate insert returned no row');
  const [correction] = await withTx(
    h.db,
    other.scope,
    systemActor('fx-correction-test'),
    async (tx) =>
      tx
        .insert(fxRateCorrections)
        .values({
          tenantId: other.scope.tenantId,
          organizationId: other.scope.organizationId,
          fxRateId: otherRate.id,
          newRateNpr: '134',
          reason: 'Pending in another tenant',
          status: 'pending_approval',
          requestedBy: other.user.id,
        })
        .returning({ id: fxRateCorrections.id }),
  );
  if (!correction) throw new Error('other tenant correction insert returned no row');
  return other;
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  world = await h.newWorld();
  await h.seedBooks(world, { state: 'trial' });

  const audit = new AuditService(h.db);
  const workflowAuthor = await createStaffUser(h.appPool, {
    ...world.scope,
    idpOrgId: world.idpOrgId,
    roleKeys: ['founder'],
  });
  const workflowPublisher = await createStaffUser(h.appPool, {
    ...world.scope,
    idpOrgId: world.idpOrgId,
    roleKeys: ['founder'],
  });
  const approvalCaller = caller;
  actAs(
    { kind: 'user', id: workflowAuthor.userId, correlationId: 'fx-workflow-author' },
    'founder',
  );
  const admin = new ApprovalsAdminService(h.db, audit, approvalCaller, () => new Date());
  await admin.createWorkflow({
    key: FX_RATE_CORRECTION_DOCUMENT_TYPE,
    name: 'Exchange rate correction',
    spec: FX_RATE_CORRECTION_WORKFLOW_SPEC,
  });
  actAs(
    { kind: 'user', id: workflowPublisher.userId, correlationId: 'fx-workflow-publisher' },
    'founder',
  );
  await admin.publish(FX_RATE_CORRECTION_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  approvals = new ApprovalsService(
    h.db,
    audit,
    notify,
    h.moduleRef.get(UserDirectory),
    approvalCaller,
    () => new Date(),
  );
  corrections = new FxRateCorrectionsService(h.db, caller, audit, approvals);
  approvals.registerSubject(new FxRateCorrectionSubject(corrections));
  money = new MoneyService(h.db, { get: () => Promise.resolve(7) } as never);
  actAs(world.user, 'finance');
}, 240_000);

afterAll(async () => {
  await h?.stop();
});

beforeEach(() => {
  actAs(world.user, 'finance');
});

describe('F22 FX rate correction workflow', () => {
  it('supersedes a saved rate only after approval and leaves existing document snapshots unchanged', async () => {
    const saved = await rate(RATE_DATE, '133');
    const invoice = await h.issueInvoice(world, {
      currency: 'USD',
      rate: '133',
      issueDate: RATE_DATE,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '0.00' }],
    });
    const before = await withTx(h.db, world.scope, world.user, (tx) =>
      money.toNprSnapshot(
        tx,
        world.scope,
        { amount: '100.00', currency: 'USD' },
        new Date('2026-12-14T06:00:00.000Z'),
      ),
    );

    const correction = await corrections.request(
      saved.id,
      { newRateNpr: '135.5', reason: 'Typed 133 instead of 135.5' },
      randomUUID(),
    );
    expect(correction).toMatchObject({
      fxRateId: saved.id,
      currency: 'USD',
      rateDate: RATE_DATE,
      oldRateNpr: '133',
      newRateNpr: '135.5',
      status: 'pending_approval',
    });
    expect(correction.requestedByName).toBeTruthy();
    const request = await approvalFor(correction.id);
    expect(request.facts).toEqual({ currency: 'USD' });

    await decide(correction.id, 'approve');

    const revisions = await withTx(h.db, world.scope, systemActor('fx-correction-test'), (tx) =>
      tx
        .select()
        .from(fxRates)
        .where(
          and(
            eq(fxRates.tenantId, world.scope.tenantId),
            eq(fxRates.currency, 'USD'),
            eq(fxRates.rateDate, RATE_DATE),
          ),
        )
        .orderBy(asc(fxRates.revision)),
    );
    expect(revisions).toHaveLength(2);
    const oldRate = revisions.find((row) => row.id === saved.id);
    const newRate = revisions.find((row) => row.id !== saved.id);
    expect(oldRate?.supersededAt).toBeInstanceOf(Date);
    expect(newRate).toMatchObject({ revision: 2, enteredBy: world.user.id });
    expect(new Dec(newRate!.rateNpr).toFixed()).toBe('135.5');
    const [appliedCorrection] = await withTx(h.db, world.scope, world.user, (tx) =>
      tx.select().from(fxRateCorrections).where(eq(fxRateCorrections.id, correction.id)),
    );
    expect(appliedCorrection?.status).toBe('applied');

    const after = await withTx(h.db, world.scope, world.user, (tx) =>
      money.toNprSnapshot(
        tx,
        world.scope,
        { amount: '100.00', currency: 'USD' },
        new Date('2026-12-14T06:00:00.000Z'),
      ),
    );
    expect(before).toMatchObject({ amountNpr: '13300.00', rate: '133' });
    expect(after).toMatchObject({ amountNpr: '13550.00', rate: '135.5' });
    const [existingItem] = await withTx(h.db, world.scope, world.user, (tx) =>
      tx.select().from(openItems).where(eq(openItems.id, invoice.openItemId)),
    );
    expect(existingItem).toBeDefined();
    expect(new Dec(existingItem!.fxRate).toFixed()).toBe('133');
    expect(existingItem!.amountNpr).toBe('133000.00');

    await expect(
      corrections.request(saved.id, { newRateNpr: '134', reason: 'Retry old row' }, randomUUID()),
    ).rejects.toMatchObject({ response: { code: 'FX_RATE_SUPERSEDED' } });
  });

  it('rejects equal and duplicate pending changes, and leaves a rejected rate current and reusable', async () => {
    const saved = await rate('2026-12-13', '133');
    await expect(
      corrections.request(
        saved.id,
        { newRateNpr: '133.000000', reason: 'Same rate' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });

    const correction = await corrections.request(
      saved.id,
      { newRateNpr: '134', reason: 'First correction' },
      randomUUID(),
    );
    await expect(
      corrections.request(
        saved.id,
        { newRateNpr: '135', reason: 'Second correction' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ response: { code: 'FX_CORRECTION_PENDING' } });

    await decide(correction.id, 'reject');
    const [unchangedRate] = await withTx(h.db, world.scope, world.user, (tx) =>
      tx.select().from(fxRates).where(eq(fxRates.id, saved.id)),
    );
    const [rejectedCorrection] = await withTx(h.db, world.scope, world.user, (tx) =>
      tx.select().from(fxRateCorrections).where(eq(fxRateCorrections.id, correction.id)),
    );
    expect(unchangedRate?.supersededAt).toBeNull();
    expect(rejectedCorrection?.status).toBe('rejected');
    await expect(
      corrections.request(
        saved.id,
        { newRateNpr: '135', reason: 'Corrected reason' },
        randomUUID(),
      ),
    ).resolves.toMatchObject({ status: 'pending_approval' });

    await expect(
      withTx(h.db, world.scope, world.user, async (tx) => {
        const result = await money.setRate(tx, 'USD', '136', '2026-12-13', 'manual');
        return result;
      }),
    ).rejects.toThrow('A USD rate for 2026-12-13 already exists');
  });

  it('lists only the caller tenant and status, and refuses a caller without an FX grant', async () => {
    const saved = await rate('2026-12-12', '133');
    await corrections.request(saved.id, { newRateNpr: '134', reason: 'Scoped row' }, randomUUID());
    const other = await insertRateCorrectionInOtherTenant();

    const list = await corrections.list({ limit: 50, offset: 0, status: 'pending_approval' });
    expect(list.total).toBe(2);
    expect(list.items.some((row) => row.fxRateId === saved.id)).toBe(true);
    const ownIds = new Set(list.items.map((row) => row.fxRateId));

    const otherUser = {
      kind: 'user' as const,
      id: other.user.id,
      correlationId: `other:${randomUUID()}`,
    };
    callerState = {
      scope: other.scope,
      actor: otherUser,
      principal: principalFor(other.scope, other.idpOrgId, other.user.id, 'finance'),
    };
    const otherList = await corrections.list({ limit: 50, offset: 0, status: 'pending_approval' });
    expect(otherList.total).toBe(1);
    expect(ownIds.has(otherList.items[0]!.fxRateId)).toBe(false);

    const reportOnlyGrants = new Map<Permission, Scope>([['gl.report.read', 'all']]);
    callerState = {
      scope: world.scope,
      actor: world.user,
      principal: {
        ...principalFor(world.scope, world.idpOrgId, world.user.id, 'finance'),
        grants: reportOnlyGrants,
      },
    };
    expect(() =>
      corrections.request(saved.id, { newRateNpr: '137', reason: 'No write grant' }, randomUUID()),
    ).toThrow('Forbidden');
  });
});
