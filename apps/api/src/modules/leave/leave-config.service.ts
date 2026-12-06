// Leave types and their dated rules (P7 unit H11; plan names/people/api.md section 9). A type ships as a draft with no
// rule; HR adds rules (each new rule ends the open earlier one the day before it starts), confirms them and activates
// the type. Rules are never edited otherwise.
import {
  type CreateLeavePolicyBody,
  type CreateLeaveTypeBody,
  type LeavePolicyDto,
  type LeaveTypeDto,
  type PeopleVersionBodySchema,
  type UpdateLeaveTypeBody,
} from '@bos/contracts';
import { leaveTypePolicies, leaveTypes, scoped, type LeaveEligibility } from '@bos/db';
import { addDays } from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, gte, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { kathmanduDay } from '../invoices/invoice-support';
import { LeaveCaller } from './leave.caller';
import {
  DEFAULT_LEAVE_TYPES,
  badRequest,
  conflict,
  leaveDbError,
  leavePolicyMissing,
  notFound,
} from './leave.rules';

/** Injection token for a test clock; production uses the system time. Every leave service reads it. */
export const LEAVE_CLOCK = Symbol('LEAVE_CLOCK');

/** `{ expectedVersion }`: the body of confirm, activate, retire and close. */
export type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
export type TypeRow = typeof leaveTypes.$inferSelect;
export type PolicyRow = typeof leaveTypePolicies.$inferSelect;

export function toPolicyDto(row: PolicyRow): LeavePolicyDto {
  return {
    id: row.id,
    leaveTypeId: row.leaveTypeId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    accrualMethod: row.accrualMethod,
    accrualDays: row.accrualDays,
    maxBalanceDays: row.maxBalanceDays,
    carryForwardCapDays: row.carryForwardCapDays,
    carryForwardExpiryMonths: row.carryForwardExpiryMonths,
    eligibility: row.eligibility as LeavePolicyDto['eligibility'],
    evidenceAfterDays: row.evidenceAfterDays,
    maxConsecutiveDays: row.maxConsecutiveDays,
    allowHalfDay: row.allowHalfDay,
    allowNegative: row.allowNegative,
    negativeLimitDays: row.negativeLimitDays,
    countNonWorkingDays: row.countNonWorkingDays,
    payrollImpact: row.payrollImpact,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    confirmedBy: row.confirmedBy,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    confirmed: row.confirmedAt !== null,
  };
}

/** True when the rule is in force on `day` (both ends inclusive). */
function inForce(row: PolicyRow, day: string): boolean {
  return row.effectiveFrom <= day && (row.effectiveTo === null || row.effectiveTo >= day);
}

export function toTypeDto(row: TypeRow, policies: PolicyRow[], today: string): LeaveTypeDto {
  const sorted = [...policies].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  const current = sorted.find((p) => inForce(p, today));
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    paid: row.paid,
    sensitive: row.sensitive,
    status: row.status,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    confirmedBy: row.confirmedBy,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    confirmed: row.confirmedAt !== null,
    policies: sorted.map(toPolicyDto),
    policyInForce: current === undefined ? null : toPolicyDto(current),
  };
}

const STATUS_ORDER = sql`CASE ${leaveTypes.status} WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END`;

@Injectable()
export class LeaveConfigService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For the daily step and other units. The caller opens the transaction.

  async ensureDefaultLeaveTypes(tx: DbTransaction, scope: TxScope): Promise<void> {
    await tx
      .insert(leaveTypes)
      .values(DEFAULT_LEAVE_TYPES.map((t) => ({ ...scope, ...t })))
      .onConflictDoNothing({
        target: [leaveTypes.tenantId, leaveTypes.organizationId, leaveTypes.key],
      });
  }

  async policyInForce(
    tx: DbTransaction,
    scope: TxScope,
    leaveTypeId: string,
    day: string,
  ): Promise<PolicyRow | null> {
    const p = leaveTypePolicies;
    const [row] = await tx
      .select()
      .from(p)
      .where(
        scoped(scope).where(
          p,
          and(
            eq(p.leaveTypeId, leaveTypeId),
            lte(p.effectiveFrom, day),
            or(isNull(p.effectiveTo), gte(p.effectiveTo, day)),
          ),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  // Routes.

  async listTypes(): Promise<LeaveTypeDto[]> {
    const { scope, actor } = this.caller.current();
    const today = this.today();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const types = await tx
          .select()
          .from(leaveTypes)
          .where(scoped(scope).where(leaveTypes))
          .orderBy(STATUS_ORDER, sql`lower(${leaveTypes.name})`);
        const policies = await tx
          .select()
          .from(leaveTypePolicies)
          .where(scoped(scope).where(leaveTypePolicies));
        const byType = new Map<string, PolicyRow[]>();
        for (const p of policies) {
          const list = byType.get(p.leaveTypeId) ?? [];
          list.push(p);
          byType.set(p.leaveTypeId, list);
        }
        return types.map((t) => toTypeDto(t, byType.get(t.id) ?? [], today));
      },
      READ_ONLY,
    );
  }

  async getType(id: string): Promise<LeaveTypeDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.findType(tx, scope, id, false);
        return this.dtoOf(tx, scope, row);
      },
      READ_ONLY,
    );
  }

  async createType(body: CreateLeaveTypeBody): Promise<LeaveTypeDto> {
    const { scope, actor, principal } = this.caller.current();
    const today = this.today();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .insert(leaveTypes)
          .values({
            ...scope,
            key: body.key,
            name: body.name,
            paid: body.paid,
            sensitive: body.sensitive,
            createdBy: principal.userId,
            confirmedAt: new Date(),
            confirmedBy: principal.userId,
          })
          .returning();
        return toTypeDto(row!, [], today);
      }),
    );
  }

  async updateType(id: string, body: UpdateLeaveTypeBody): Promise<LeaveTypeDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        await this.findType(tx, scope, id, true);
        const edits: Partial<Pick<TypeRow, 'name' | 'paid' | 'sensitive'>> = {};
        if (body.type.name !== undefined) edits.name = body.type.name;
        if (body.type.paid !== undefined) edits.paid = body.type.paid;
        if (body.type.sensitive !== undefined) edits.sensitive = body.type.sensitive;
        const row = await updateVersioned(tx, leaveTypes, id, body.expectedVersion, {
          ...edits,
          confirmedAt: new Date(),
          confirmedBy: principal.userId,
          updatedAt: new Date(),
        });
        return this.dtoOf(tx, scope, row);
      }),
    );
  }

  async addPolicy(id: string, body: CreateLeavePolicyBody): Promise<LeaveTypeDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        await this.findType(tx, scope, id, true);
        const p = body.policy;
        if (p.accrualMethod !== 'none' && p.accrualDays == null)
          throw badRequest('Enter the days this rule earns.');
        if (!p.allowNegative && p.negativeLimitDays != null)
          throw badRequest('A negative limit needs "Allow a negative balance".');
        if (p.effectiveTo != null && p.effectiveTo < p.effectiveFrom)
          throw badRequest('The end date is before the start date.');

        const t = leaveTypePolicies;
        const [open] = await tx
          .select()
          .from(t)
          .where(
            scoped(scope).where(
              t,
              and(
                eq(t.leaveTypeId, id),
                isNull(t.effectiveTo),
                lt(t.effectiveFrom, p.effectiveFrom),
              ),
            ),
          )
          .for('update');
        if (open !== undefined) {
          await updateVersioned(tx, t, open.id, open.version, {
            effectiveTo: addDays(p.effectiveFrom, -1),
            updatedAt: new Date(),
          });
        }
        await tx.insert(t).values({
          ...scope,
          leaveTypeId: id,
          effectiveFrom: p.effectiveFrom,
          effectiveTo: p.effectiveTo ?? null,
          accrualMethod: p.accrualMethod,
          accrualDays: p.accrualDays ?? null,
          maxBalanceDays: p.maxBalanceDays ?? null,
          carryForwardCapDays: p.carryForwardCapDays ?? null,
          carryForwardExpiryMonths: p.carryForwardExpiryMonths ?? null,
          eligibility: p.eligibility as LeaveEligibility,
          evidenceAfterDays: p.evidenceAfterDays ?? null,
          maxConsecutiveDays: p.maxConsecutiveDays ?? null,
          allowHalfDay: p.allowHalfDay,
          allowNegative: p.allowNegative,
          negativeLimitDays: p.negativeLimitDays ?? null,
          countNonWorkingDays: p.countNonWorkingDays,
          payrollImpact: p.payrollImpact,
          createdBy: principal.userId,
        });
        const row = await updateVersioned(tx, leaveTypes, id, body.expectedVersion, {
          updatedAt: new Date(),
        });
        return this.dtoOf(tx, scope, row);
      }),
    );
  }

  async confirmPolicy(
    id: string,
    policyId: string,
    body: PeopleVersionBody,
  ): Promise<LeaveTypeDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        await this.findType(tx, scope, id, true);
        const t = leaveTypePolicies;
        const [policy] = await tx
          .select({ id: t.id })
          .from(t)
          .where(scoped(scope).where(t, and(eq(t.id, policyId), eq(t.leaveTypeId, id))))
          .for('update');
        if (policy === undefined) throw notFound('Leave rule');
        const row = await updateVersioned(tx, leaveTypes, id, body.expectedVersion, {
          updatedAt: new Date(),
        });
        await tx
          .update(t)
          .set({
            confirmedAt: new Date(),
            confirmedBy: principal.userId,
            updatedAt: new Date(),
            version: sql`${t.version} + 1`,
          })
          .where(scoped(scope).where(t, eq(t.id, policyId)));
        return this.dtoOf(tx, scope, row);
      }),
    );
  }

  async activate(id: string, body: PeopleVersionBody): Promise<LeaveTypeDto> {
    const { scope, actor } = this.caller.current();
    const today = this.today();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const current = await this.findType(tx, scope, id, true);
        if (current.status === 'active') return this.dtoOf(tx, scope, current);
        const p = await this.policyInForce(tx, scope, id, today);
        if (p === null || (p.accrualMethod !== 'none' && p.accrualDays === null))
          throw leavePolicyMissing();
        const row = await updateVersioned(tx, leaveTypes, id, body.expectedVersion, {
          status: 'active',
          updatedAt: new Date(),
        });
        return this.dtoOf(tx, scope, row);
      }),
    );
  }

  async retire(id: string, body: PeopleVersionBody): Promise<LeaveTypeDto> {
    const { scope, actor } = this.caller.current();
    return this.writing(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const current = await this.findType(tx, scope, id, true);
        if (current.status !== 'active')
          throw conflict('Only an active leave type can be retired.');
        const row = await updateVersioned(tx, leaveTypes, id, body.expectedVersion, {
          status: 'retired',
          updatedAt: new Date(),
        });
        return this.dtoOf(tx, scope, row);
      }),
    );
  }

  // Helpers.

  private today(): string {
    return kathmanduDay(this.clock());
  }

  /** Runs a write and turns a known constraint refusal into its HTTP answer. */
  private async writing<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
  }

  /** The type row in scope, locked for update when asked; 404 when it is not in the entity. */
  private async findType(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<TypeRow> {
    const query = tx
      .select()
      .from(leaveTypes)
      .where(scoped(scope).where(leaveTypes, eq(leaveTypes.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    if (row === undefined) throw notFound('Leave type');
    return row;
  }

  private async dtoOf(tx: DbTransaction, scope: TxScope, row: TypeRow): Promise<LeaveTypeDto> {
    const policies = await tx
      .select()
      .from(leaveTypePolicies)
      .where(scoped(scope).where(leaveTypePolicies, eq(leaveTypePolicies.leaveTypeId, row.id)))
      .orderBy(asc(leaveTypePolicies.effectiveFrom));
    return toTypeDto(row, policies, this.today());
  }
}
