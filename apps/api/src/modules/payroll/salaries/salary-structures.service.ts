// Salary structures (P7 unit F29): the entity's named lists of payroll components with optional default amounts.
// The default amounts stay in salary_structures.components and the DTO; an audit row names the component count.
import type { SalaryStructureDto, SaveSalaryStructureBody } from '@bos/contracts';
import { payrollComponents, salaryStructures, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { pgError } from '../../invoices/invoice-support';
import { PayrollError } from '../config/payroll-components.service';
import { salaryStructureDto, structureComponentIssue } from './employee-salaries.rules';
import { PayrollSalariesCaller } from './payroll-salaries.caller';

const nameTaken = (name: string) =>
  new PayrollError(
    'salary_structure_name_taken',
    `Another salary structure is already called ${name}`,
  );

const isNameTaken = (error: unknown): boolean => {
  const pg = pgError(error);
  return pg?.code === '23505' && pg.constraint === 'salary_structures_tenant_org_name_unique';
};

function storedComponents(
  components: SaveSalaryStructureBody['components'],
): { componentId: string; defaultAmount?: string; formulaOverride?: string }[] {
  return components.map((component) => ({
    componentId: component.componentId,
    ...(component.defaultAmount === undefined ? {} : { defaultAmount: component.defaultAmount }),
    ...(component.formulaOverride === undefined
      ? {}
      : { formulaOverride: component.formulaOverride }),
  }));
}

@Injectable()
export class SalaryStructuresService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollSalariesCaller,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  list(): Promise<SalaryStructureDto[]> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('payroll.salary.read');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const t = salaryStructures;
        const rows = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t))
          .orderBy(asc(t.status), asc(sql`lower(${t.name})`));
        return rows.map(salaryStructureDto);
      },
      READ_ONLY,
    );
  }

  create(body: SaveSalaryStructureBody, key: string): Promise<SalaryStructureDto> {
    this.authz.assert('payroll.salary.read');
    return this.command('payroll.structure.create', key, null, body, async (tx, scope) => {
      await this.checkComponents(tx, scope, body.components);
      await this.assertNameFree(tx, scope, body.name, null);
      const [row] = await tx
        .insert(salaryStructures)
        .values({
          ...scope,
          name: body.name,
          components: storedComponents(body.components),
          status: body.status ?? 'active',
        })
        .returning();
      await this.audit.record(tx, {
        action: 'payroll.structure.saved',
        entityType: 'salary_structures',
        entityId: row!.id,
        after: { name: row!.name, status: row!.status, components: body.components.length },
      });
      return { status: 201, response: salaryStructureDto(row!) };
    }).catch((error: unknown) => {
      if (isNameTaken(error)) throw nameTaken(body.name);
      throw error;
    });
  }

  update(id: string, body: SaveSalaryStructureBody, key: string): Promise<SalaryStructureDto> {
    this.authz.assert('payroll.salary.read');
    return this.command('payroll.structure.update', key, id, body, async (tx, scope) => {
      if (body.expectedVersion === undefined) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'expectedVersion is required',
        });
      }
      const t = salaryStructures;
      const [row] = await tx
        .select()
        .from(t)
        .where(scoped(scope).where(t, eq(t.id, id)))
        .for('update');
      if (!row) {
        throw new NotFoundException({
          code: 'not_found',
          message: 'Salary structure not found',
        });
      }
      if (row.version !== body.expectedVersion) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This salary structure changed since you opened it',
        });
      }
      await this.checkComponents(tx, scope, body.components);
      await this.assertNameFree(tx, scope, body.name, id);
      const [updated] = await tx
        .update(t)
        .set({
          name: body.name,
          components: storedComponents(body.components),
          status: body.status ?? row.status,
          version: row.version + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(t, eq(t.id, id)))
        .returning();
      await this.audit.record(tx, {
        action: 'payroll.structure.saved',
        entityType: 'salary_structures',
        entityId: updated!.id,
        before: { name: row.name, status: row.status, components: row.components.length },
        after: {
          name: updated!.name,
          status: updated!.status,
          components: body.components.length,
        },
      });
      return { status: 200, response: salaryStructureDto(updated!) };
    }).catch((error: unknown) => {
      if (isNameTaken(error)) throw nameTaken(body.name);
      throw error;
    });
  }

  private async checkComponents(
    tx: DbTransaction,
    scope: TxScope,
    components: SaveSalaryStructureBody['components'],
  ): Promise<void> {
    if (components.length === 0) return;
    const ids = [...new Set(components.map((component) => component.componentId))];
    const rows = await tx
      .select({ id: payrollComponents.id, status: payrollComponents.status })
      .from(payrollComponents)
      .where(scoped(scope).where(payrollComponents, inArray(payrollComponents.id, ids)));
    const activeIds = new Set(rows.filter((row) => row.status === 'active').map((row) => row.id));
    const issue = structureComponentIssue(components, activeIds);
    if (issue !== null) {
      throw new PayrollError(
        'salary_amounts_invalid',
        issue.message,
        issue.componentId === undefined ? undefined : { componentId: issue.componentId },
      );
    }
  }

  private async assertNameFree(
    tx: DbTransaction,
    scope: TxScope,
    name: string,
    excludeId: string | null,
  ): Promise<void> {
    const t = salaryStructures;
    const where =
      excludeId === null
        ? scoped(scope).where(t, sql`lower(${t.name}) = lower(${name})`)
        : scoped(scope).where(t, and(sql`lower(${t.name}) = lower(${name})`, ne(t.id, excludeId)));
    const [taken] = await tx.select({ id: t.id }).from(t).where(where).limit(1);
    if (taken !== undefined) throw nameTaken(name);
  }

  /** One write: caller check, transaction, and the Idempotency-Key replay keyed to the entity and the row. */
  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    work: (tx: DbTransaction, scope: TxScope) => Promise<{ status: number; response: T }>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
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
        async () => work(tx, scope),
      );
      return done.response;
    });
  }
}
