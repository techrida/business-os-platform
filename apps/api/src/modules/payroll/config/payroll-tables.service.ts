// Dated payroll band tables (P7 F28).
import type { PayrollTableDto, PayrollTableListQuery, SavePayrollTableBody } from '@bos/contracts';
import { payrollTables, scoped } from '@bos/db';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';
import { tableDto, validateBands } from './payroll-config.rules';
import { PayrollLockedCheck } from './payroll-locked-check';
import {
  PayrollError,
  assertPayrollConfigReader,
  assertPayrollConfigWriter,
} from './payroll-components.service';

@Injectable()
export class PayrollTablesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollConfigCaller,
    private readonly audit: AuditService,
    private readonly locked: PayrollLockedCheck,
  ) {}

  assertReader(): PayrollConfigCallerInfo {
    return assertPayrollConfigReader(this.caller);
  }

  assertWriter(): PayrollConfigCallerInfo {
    return assertPayrollConfigWriter(this.caller);
  }

  async list(query: PayrollTableListQuery): Promise<PayrollTableDto[]> {
    const { scope, actor } = assertPayrollConfigReader(this.caller);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const t = payrollTables;
        const where =
          query.key === undefined
            ? scoped(scope).where(t)
            : scoped(scope).where(t, eq(t.key, query.key));
        const rows = await tx
          .select()
          .from(t)
          .where(where)
          .orderBy(asc(t.key), desc(t.effectiveFrom));
        return rows.map(tableDto);
      },
      READ_ONLY,
    );
  }

  save(body: SavePayrollTableBody, key: string): Promise<PayrollTableDto> {
    return this.command('payroll.table.save', key, null, body, 200, async (tx, scope) => {
      validateBands(body.rows);
      const t = payrollTables;
      const same = await tx
        .select()
        .from(t)
        .where(
          scoped(scope).where(
            t,
            and(
              eq(t.key, body.key),
              sql`${t.dimension} = ${JSON.stringify(body.dimension)}::jsonb`,
            ),
          ),
        )
        .orderBy(desc(t.effectiveFrom))
        .for('update');
      const clash = same.find((row) => row.effectiveFrom >= body.effectiveFrom);
      if (clash !== undefined) {
        throw new PayrollError(
          'payroll_table_invalid',
          `A table for this key and dimension already starts on ${clash.effectiveFrom}`,
          { effectiveFrom: clash.effectiveFrom },
        );
      }
      await this.locked.assertOpen(tx, scope, body.effectiveFrom);
      const latest = same[0];
      const now = new Date();
      if (
        latest !== undefined &&
        (latest.effectiveTo === null || latest.effectiveTo > body.effectiveFrom)
      ) {
        await tx
          .update(t)
          .set({
            effectiveTo: body.effectiveFrom,
            version: latest.version + 1,
            updatedAt: now,
          })
          .where(scoped(scope).where(t, eq(t.id, latest.id)));
      }
      const inserted = await tx
        .insert(t)
        .values({
          ...scope,
          key: body.key,
          effectiveFrom: body.effectiveFrom,
          effectiveTo: null,
          dimension: body.dimension,
          rows: body.rows,
        })
        .returning();
      const row = inserted[0];
      if (row === undefined) throw new Error('payroll table insert returned no row');
      const dto = tableDto(row);
      await this.audit.record(tx, {
        action: 'payroll.table.saved',
        entityType: 'payroll_tables',
        entityId: row.id,
        after: dto,
      });
      return dto;
    });
  }

  /** One write: writer check, transaction, and the Idempotency-Key replay keyed to the entity and the row. */
  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.assertWriter();
    if (actor.kind !== 'user') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }
}
