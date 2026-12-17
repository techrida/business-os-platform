import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createDb, createStaffUser, createTenantWithEntity, type DbHandle } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';

import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import { ApprovalsService } from '../../../approvals/requests.service';
import { GlPosterService } from '../../engine/gl-poster.service';
import { PostingGateRegistry } from '../../engine/posting-gate.registry';
import { PostingLoaderRegistry } from '../../engine/posting-loader.registry';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from '../gl-periods.rules';

export interface SystemClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface PeriodsWorld {
  scope: TxScope;
  idpOrgId: string;
  finance1: string;
  finance2: string | null;
  founder: string;
}

export interface FullPeriodsWorld extends PeriodsWorld {
  finance2: string;
}

export const key = () => randomUUID();

export async function httpErrorOf(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

export const bodyOf = (e: HttpException) =>
  e.getResponse() as {
    code?: string;
    message?: string;
    reason?: string;
    details?: Record<string, string>;
  };

export function dummyGlPoster(): GlPosterService {
  return new GlPosterService(
    {} as never,
    {} as never,
    new PostingLoaderRegistry(),
    new PostingGateRegistry(),
    {} as never,
    {} as never,
  );
}

export interface PeriodsHarnessOptions {
  maxAppPool?: number;
  correlationId?: string;
  actorId?: string;
}

export async function createPeriodsHarness(options: PeriodsHarnessOptions = {}) {
  const correlationId = options.correlationId ?? 'gl-periods-test';
  const actorId = options.actorId ?? `system:${correlationId}`;
  const testDb: TestDatabase = await createTestDatabase();
  const ownerHandle: DbHandle = createDb(testDb.ownerUrl, { max: 2 });
  const appHandle: DbHandle = createDb(testDb.appNoRlsUrl, { max: options.maxAppPool ?? 8 });
  appHandle.pool.on('error', () => undefined);
  const ownerPool = ownerHandle.pool;
  const appPool = appHandle.pool;
  const db = appHandle.db as unknown as Db;

  const current: {
    world: PeriodsWorld | null;
    userId: string;
    role: RoleKey;
    orgKind: 'staff' | 'customer';
    grants?: Map<Permission, Scope> | undefined;
  } = {
    world: null,
    userId: '',
    role: 'finance',
    orgKind: 'staff',
  };

  function as(
    w: PeriodsWorld,
    userId: string,
    role: RoleKey = 'finance',
    opts?: { orgKind?: 'staff' | 'customer'; grants?: Map<Permission, Scope> | undefined },
  ): void {
    current.world = w;
    current.userId = userId;
    current.role = role;
    current.orgKind = opts?.orgKind ?? 'staff';
    current.grants = opts?.grants;
  }

  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...current.world!.scope,
    orgKind: current.orgKind,
    partyId: null,
    idpOrgId: current.world!.idpOrgId,
    roles: [current.role],
    departmentId: null,
    status: 'active',
    grants:
      current.grants ??
      (new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<Permission, Scope>),
  });

  const caller = {
    current: () => ({
      scope: current.world!.scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId },
      principal: principalNow(),
    }),
  };

  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };

  const rolesOf = new Map<string, Record<string, string[]>>();
  const directory = {
    userIdsWithRole: vi.fn((scope: TxScope, role: string) =>
      Promise.resolve(rolesOf.get(scope.tenantId)?.[role] ?? []),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };

  const audit = new AuditService(db);
  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());

  type PoolLike = DbHandle['pool'];

  async function runInTx<T>(
    pool: PoolLike,
    scope: TxScope,
    work: (c: SystemClient) => Promise<T>,
  ): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      for (const [k, v] of Object.entries({
        'bos.tenant_id': scope.tenantId,
        'bos.organization_id': scope.organizationId,
        'bos.actor_kind': 'system',
        'bos.actor_id': actorId,
        'bos.correlation_id': randomUUID(),
        'bos.ip': '',
        'bos.user_agent': '',
      })) {
        await c.query('SELECT set_config($1, $2, true)', [k, v]);
      }
      const result = await work(c);
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  async function asSystem(
    w: { scope: TxScope },
    work: (c: SystemClient) => Promise<unknown>,
  ): Promise<void> {
    await runInTx(ownerPool, w.scope, work);
  }

  async function setBooks(
    w: PeriodsWorld,
    state: 'setup' | 'trial' | 'live',
    generation = 1,
  ): Promise<void> {
    const live = state === 'live';
    await asSystem(w, (c) =>
      c.query(
        `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
         VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END, CASE WHEN $4 THEN $5::uuid END, $6)
         ON CONFLICT (tenant_id, organization_id) DO UPDATE
           SET state = EXCLUDED.state, opened_at = EXCLUDED.opened_at, opened_by = EXCLUDED.opened_by,
               current_generation = EXCLUDED.current_generation`,
        [w.scope.tenantId, w.scope.organizationId, state, live, w.finance1, generation],
      ),
    );
  }

  const setBooksLive = (w: PeriodsWorld) => setBooks(w, 'live', 1);

  async function publishWorkflow(
    w: PeriodsWorld,
    spec: unknown = GL_PERIOD_REOPEN_WORKFLOW_SPEC,
    version = 1,
  ): Promise<void> {
    as(w, w.founder, 'founder');
    const clock = () => new Date();
    const admin = new ApprovalsAdminService(db, audit, caller, clock);
    const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), clock);
    if (version === 1) {
      await admin.createWorkflow({
        key: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
        name: 'Period reopen',
        spec,
      });
    } else {
      await admin.addVersion(GL_PERIOD_REOPEN_DOCUMENT_TYPE, spec);
    }
    await publisher.publish(GL_PERIOD_REOPEN_DOCUMENT_TYPE, version, SKIP_LIVE_PUBLISHER_CHECK);
  }

  async function newWorld(
    opts: {
      onlyFinance1?: boolean;
      soloFounderOnly?: boolean;
      skipWorkflow?: boolean;
      liveBooks?: boolean;
    } = {},
  ): Promise<PeriodsWorld> {
    const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
    const scope = { tenantId, organizationId };
    const staff = async (roleKey: string) =>
      (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
    const founder = await staff('founder');
    const finance1 = opts.soloFounderOnly ? founder : await staff('finance');
    const finance2 = opts.onlyFinance1 || opts.soloFounderOnly ? null : await staff('finance');
    rolesOf.set(tenantId, {
      finance: opts.soloFounderOnly ? [] : finance2 === null ? [finance1] : [finance1, finance2],
      founder: [founder],
    });
    const w: PeriodsWorld = { scope, idpOrgId, finance1, finance2, founder };
    if (opts.liveBooks) await setBooksLive(w);
    if (!opts.skipWorkflow) await publishWorkflow(w);
    as(w, finance1, opts.soloFounderOnly ? 'founder' : 'finance');
    return w;
  }

  async function decide(
    w: PeriodsWorld,
    userId: string,
    role: RoleKey,
    requestId: string,
    action: 'approve' | 'reject' = 'approve',
  ): Promise<void> {
    as(w, userId, role);
    const { rows } = await ownerPool.query<{ version: number }>(
      'SELECT version FROM app.approval_requests WHERE id = $1',
      [requestId],
    );
    await approvals.act(
      requestId,
      action === 'approve'
        ? { action, expectedVersion: rows[0]!.version }
        : { action, comment: 'Not ready', expectedVersion: rows[0]!.version },
      key(),
    );
  }

  async function auditCount(w: PeriodsWorld, action: string, entityId?: string): Promise<number> {
    const { rows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR entity_id = $3::text)`,
      [w.scope.tenantId, action, entityId ?? null],
    );
    return rows[0]!.n;
  }

  async function insertAccount(
    w: PeriodsWorld,
    code: string,
    type: string,
    normalSide: string,
  ): Promise<string> {
    return runInTx(appPool, w.scope, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
         VALUES ($1, $2, $3, $3, $4, $5, '2020-01-01') RETURNING id`,
        [w.scope.tenantId, w.scope.organizationId, code, type, normalSide],
      );
      return rows[0]!.id;
    });
  }

  async function insertJournal(
    w: PeriodsWorld,
    accountingDate: string,
    lines: { accountId: string; debit: string; credit: string }[],
  ): Promise<void> {
    const total = lines.reduce((sum, line) => sum + Number(line.debit), 0);
    const sourceId = randomUUID();
    await runInTx(appPool, w.scope, async (c) => {
      const ev = await c.query<{ id: string }>(
        `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
         VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued', $4) RETURNING id`,
        [w.scope.tenantId, w.scope.organizationId, sourceId, accountingDate],
      );
      const journal = await c.query<{ id: string }>(
        `INSERT INTO app.journals
           (tenant_id, organization_id, generation, posting_event_id, accounting_date, document_date,
            journal_type, source_type, source_id, total_npr)
         VALUES ($1, $2, 1, $3, $4, $4, 'system', 'tax_invoice', $5, $6) RETURNING id`,
        [
          w.scope.tenantId,
          w.scope.organizationId,
          ev.rows[0]!.id,
          accountingDate,
          sourceId,
          total.toFixed(2),
        ],
      );
      for (const [index, line] of lines.entries()) {
        await c.query(
          `INSERT INTO app.journal_lines
             (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr, credit_npr,
              currency, amount, fx_rate, accounting_date, generation)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', $8, 1, $9, 1)`,
          [
            w.scope.tenantId,
            w.scope.organizationId,
            journal.rows[0]!.id,
            index + 1,
            line.accountId,
            line.debit,
            line.credit,
            line.debit !== '0.00' ? line.debit : line.credit,
            accountingDate,
          ],
        );
      }
    });
  }

  const modules: TestingModule[] = [];
  const trackModule = <T extends TestingModule>(moduleRef: T): T => {
    modules.push(moduleRef);
    return moduleRef;
  };

  async function close(): Promise<void> {
    for (const moduleRef of modules) {
      await moduleRef.close();
    }
    await appHandle.close();
    await ownerHandle.close();
    await testDb.drop();
  }

  return {
    testDb,
    ownerPool,
    appPool,
    db,
    audit,
    approvals,
    notify,
    directory,
    caller,
    rolesOf,
    as,
    principalNow,
    asSystem,
    setBooks,
    setBooksLive,
    publishWorkflow,
    newWorld,
    decide,
    auditCount,
    insertAccount,
    insertJournal,
    trackModule,
    close,
  };
}

export type PeriodsHarness = Awaited<ReturnType<typeof createPeriodsHarness>>;
