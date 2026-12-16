// Payroll components: errors, access checks, commands and the in-force read (P7 F28).
import type {
  CreateComponentVersionBody,
  CreatePayrollComponentBody,
  PayrollComponentDto,
  UpdatePayrollComponentBody,
} from '@bos/contracts';
import {
  glAccountLinks,
  payrollComponentVersions,
  payrollComponents,
  payrollTables,
  scoped,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import type { CalcComponent, CalcTable } from '../formula/evaluator';
import { FormulaError, formulaNames, parseFormula } from '../formula/parser';
import {
  assertFormulaFits,
  componentDto,
  findCycle,
  versionDto,
  type PayrollComponentRow,
  type PayrollComponentVersionRow,
} from './payroll-config.rules';
import { PayrollConfigCaller, type PayrollConfigCallerInfo } from './payroll-config.caller';
import { PayrollLockedCheck } from './payroll-locked-check';

export const PAYROLL_ERROR_CODES = {
  payroll_component_code_taken: HttpStatus.CONFLICT,
  payroll_version_overlaps_locked_run: HttpStatus.CONFLICT,
  payroll_formula_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  payroll_table_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  salary_structure_name_taken: HttpStatus.CONFLICT,
  salary_change_pending: HttpStatus.CONFLICT,
  salary_effective_in_locked_run: HttpStatus.CONFLICT,
  salary_amounts_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  payroll_register_not_locked: HttpStatus.CONFLICT,
  payroll_run_exists: HttpStatus.CONFLICT,
  payroll_calculation_running: HttpStatus.CONFLICT,
  payroll_run_has_blockers: HttpStatus.CONFLICT,
  payroll_run_example_config: HttpStatus.CONFLICT,
  payroll_run_stale: HttpStatus.CONFLICT,
  payroll_run_paid: HttpStatus.CONFLICT,
  payroll_run_not_locked: HttpStatus.CONFLICT,
  payroll_run_trial: HttpStatus.CONFLICT,
  payslip_document_pending: HttpStatus.CONFLICT,
} as const;
export type PayrollErrorCode = keyof typeof PAYROLL_ERROR_CODES;

export class PayrollError extends HttpException {
  constructor(
    readonly code: PayrollErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYROLL_ERROR_CODES[code]);
  }
}

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const READ_PERMISSIONS = ['payroll.config.write', 'payroll.run.read'] as const;

/** 403 unless active staff holding payroll.config.write or payroll.run.read. */
export function assertPayrollConfigReader(caller: PayrollConfigCaller): PayrollConfigCallerInfo {
  const info = caller.current();
  const { principal } = info;
  if (principal.orgKind !== 'staff') throw forbidden('no_permission');
  if (principal.status !== 'active') throw forbidden('inactive_user');
  if (!READ_PERMISSIONS.some((permission) => can(principal, permission).allowed)) {
    throw forbidden('no_permission');
  }
  return info;
}

/** 403 unless active staff holding payroll.config.write. */
export function assertPayrollConfigWriter(caller: PayrollConfigCaller): PayrollConfigCallerInfo {
  const info = caller.current();
  const { principal } = info;
  if (principal.orgKind !== 'staff') throw forbidden('no_permission');
  if (principal.status !== 'active') throw forbidden('inactive_user');
  if (!can(principal, 'payroll.config.write').allowed) throw forbidden('no_permission');
  return info;
}

function asPayrollError(error: unknown): never {
  if (error instanceof FormulaError) {
    throw new PayrollError('payroll_formula_invalid', error.message, {
      position: String(error.position),
      message: error.message,
    });
  }
  throw error;
}

function pgError(error: unknown): { code?: string; constraint?: string } | undefined {
  for (
    let e: unknown = error, depth = 0;
    typeof e === 'object' && e !== null && depth < 3;
    depth++
  ) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && code.length === 5) {
      return { code, ...(typeof constraint === 'string' ? { constraint } : {}) };
    }
    e = cause;
  }
  return undefined;
}

const isUnique = (error: unknown, constraint: string): boolean => {
  const e = pgError(error);
  return e?.code === '23505' && e.constraint === constraint;
};

const codeTaken = (code: string) =>
  new PayrollError(
    'payroll_component_code_taken',
    `Another payroll component already uses the code ${code}`,
    {
      code,
    },
  );

const blankToNull = (formula: string | undefined): string | null =>
  formula === undefined || formula.trim() === '' ? null : formula;

@Injectable()
export class PayrollComponentsService {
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

  async list(): Promise<PayrollComponentDto[]> {
    const { scope, actor } = assertPayrollConfigReader(this.caller);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const t = payrollComponents;
        const rows = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t))
          .orderBy(asc(t.sort), asc(sql`lower(${t.code})`));
        const versions = await tx
          .select()
          .from(payrollComponentVersions)
          .where(scoped(scope).where(payrollComponentVersions));
        const links = await tx
          .select({ ownerId: glAccountLinks.ownerId, purpose: glAccountLinks.purpose })
          .from(glAccountLinks)
          .where(
            scoped(scope).where(glAccountLinks, eq(glAccountLinks.ownerType, 'payroll_component')),
          );
        const versionsOf = new Map<string, PayrollComponentVersionRow[]>();
        for (const version of versions) {
          const list = versionsOf.get(version.componentId) ?? [];
          list.push(version);
          versionsOf.set(version.componentId, list);
        }
        const purposesOf = new Map<string, Set<string>>();
        for (const link of links) {
          const set = purposesOf.get(link.ownerId) ?? new Set<string>();
          set.add(link.purpose);
          purposesOf.set(link.ownerId, set);
        }
        return rows.map((row) =>
          componentDto(row, versionsOf.get(row.id) ?? [], purposesOf.get(row.id) ?? new Set()),
        );
      },
      READ_ONLY,
    );
  }

  create(body: CreatePayrollComponentBody, key: string): Promise<PayrollComponentDto> {
    return this.command(
      'payroll.component.create',
      key,
      null,
      body,
      201,
      async (tx, scope, actor) => {
        const taken = await tx
          .select({ id: payrollComponents.id })
          .from(payrollComponents)
          .where(
            scoped(scope).where(
              payrollComponents,
              sql`lower(${payrollComponents.code}) = lower(${body.code})`,
            ),
          )
          .limit(1);
        if (taken.length > 0) throw codeTaken(body.code);
        const knownCodes = await this.activeCodes(tx, scope);
        const tableKeys = await this.tableKeys(tx, scope);
        assertFormulaFits({
          code: body.code,
          calc: body.calc,
          formula: body.version.formula,
          params: body.version.params,
          knownCodes,
          tableKeys,
        });
        let row: PayrollComponentRow;
        try {
          const inserted = await tx
            .insert(payrollComponents)
            .values({
              ...scope,
              code: body.code,
              name: body.name,
              kind: body.kind,
              calc: body.calc,
              tags: body.tags,
              sort: body.sort,
            })
            .returning();
          const created = inserted[0];
          if (created === undefined) throw new Error('payroll component insert returned no row');
          row = created;
        } catch (error) {
          if (isUnique(error, 'payroll_components_tenant_org_code_unique')) {
            throw codeTaken(body.code);
          }
          throw error;
        }
        const insertedVersions = await tx
          .insert(payrollComponentVersions)
          .values({
            ...scope,
            componentId: row.id,
            effectiveFrom: body.version.effectiveFrom,
            effectiveTo: null,
            formula: blankToNull(body.version.formula),
            params: body.version.params,
            createdBy: actor.id,
          })
          .returning();
        const version = insertedVersions[0];
        if (version === undefined) throw new Error('payroll version insert returned no row');
        const dto = componentDto(row, [version], new Set());
        await this.audit.record(tx, {
          action: 'payroll.component.created',
          entityType: 'payroll_components',
          entityId: row.id,
          after: dto,
        });
        return dto;
      },
    );
  }

  update(id: string, body: UpdatePayrollComponentBody, key: string): Promise<PayrollComponentDto> {
    return this.command('payroll.component.update', key, id, body, 200, async (tx, scope) => {
      const t = payrollComponents;
      const where = scoped(scope).where(t, eq(t.id, id));
      const [before] = await tx.select().from(t).where(where).for('update');
      if (before === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Payroll component not found' });
      }
      if (before.version !== body.expectedVersion) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This component changed since you opened it',
        });
      }
      if (body.component.status === 'retired' && before.status === 'active') {
        const others = await tx
          .select({ id: t.id, code: t.code })
          .from(t)
          .where(scoped(scope).where(t, and(eq(t.status, 'active'), ne(t.id, id))))
          .orderBy(asc(t.sort), asc(sql`lower(${t.code})`));
        if (others.length > 0) {
          const open = await tx
            .select({
              componentId: payrollComponentVersions.componentId,
              formula: payrollComponentVersions.formula,
            })
            .from(payrollComponentVersions)
            .where(
              scoped(scope).where(
                payrollComponentVersions,
                and(
                  isNull(payrollComponentVersions.effectiveTo),
                  inArray(
                    payrollComponentVersions.componentId,
                    others.map((other) => other.id),
                  ),
                ),
              ),
            );
          const uses = new Set<string>();
          for (const version of open) {
            if (version.formula === null || version.formula.trim() === '') continue;
            if (formulaNames(parseFormula(version.formula)).components.has(before.code)) {
              uses.add(version.componentId);
            }
          }
          const user = others.find((other) => uses.has(other.id));
          if (user !== undefined) {
            throw new UnprocessableEntityException({
              code: 'unprocessable',
              message: `${user.code} uses this component in its formula`,
            });
          }
        }
      }
      const now = new Date();
      const changes: Partial<typeof payrollComponents.$inferInsert> = {
        version: before.version + 1,
        updatedAt: now,
      };
      if (body.component.name !== undefined) changes.name = body.component.name;
      if (body.component.tags !== undefined) changes.tags = body.component.tags;
      if (body.component.sort !== undefined) changes.sort = body.component.sort;
      if (body.component.status !== undefined) {
        changes.status = body.component.status;
        changes.retiredAt = body.component.status === 'retired' ? now : null;
      }
      const [row] = await tx.update(t).set(changes).where(where).returning();
      if (row === undefined) throw new Error('payroll component update returned no row');
      const versions = await tx
        .select()
        .from(payrollComponentVersions)
        .where(
          scoped(scope).where(
            payrollComponentVersions,
            eq(payrollComponentVersions.componentId, id),
          ),
        )
        .orderBy(desc(payrollComponentVersions.effectiveFrom));
      const purposes = await this.linkPurposes(tx, scope, id);
      const dto = componentDto(row, versions, purposes);
      await this.audit.record(tx, {
        action: 'payroll.component.updated',
        entityType: 'payroll_components',
        entityId: id,
        before: componentDto(before, versions, purposes),
        after: dto,
      });
      return dto;
    });
  }

  addVersion(
    id: string,
    body: CreateComponentVersionBody,
    key: string,
  ): Promise<PayrollComponentDto> {
    return this.command(
      'payroll.component_version.create',
      key,
      id,
      body,
      201,
      async (tx, scope, actor) => {
        const t = payrollComponents;
        const where = scoped(scope).where(t, eq(t.id, id));
        const [row] = await tx.select().from(t).where(where).for('update');
        if (row === undefined) {
          throw new NotFoundException({
            code: 'not_found',
            message: 'Payroll component not found',
          });
        }
        if (row.status === 'retired') {
          throw new UnprocessableEntityException({
            code: 'unprocessable',
            message: 'A retired component gets no new version',
          });
        }
        const versions = await tx
          .select()
          .from(payrollComponentVersions)
          .where(
            scoped(scope).where(
              payrollComponentVersions,
              eq(payrollComponentVersions.componentId, id),
            ),
          )
          .orderBy(desc(payrollComponentVersions.effectiveFrom))
          .for('update');
        const latest = versions[0];
        if (latest === undefined) throw new Error('payroll component has no version');
        if (body.effectiveFrom <= latest.effectiveFrom) {
          throw new UnprocessableEntityException({
            code: 'unprocessable',
            message: `A new version must start after ${latest.effectiveFrom}`,
          });
        }
        await this.locked.assertOpen(tx, scope, body.effectiveFrom);
        const knownCodes = await this.activeCodes(tx, scope, id);
        const tableKeys = await this.tableKeys(tx, scope);
        const tree = assertFormulaFits({
          code: row.code,
          calc: row.calc,
          formula: body.formula,
          params: body.params,
          knownCodes,
          tableKeys,
        });
        if (tree !== null) {
          const deps = new Map<string, string[]>();
          deps.set(row.code, [...formulaNames(tree).components.keys()]);
          const others = await tx
            .select({ id: t.id, code: t.code })
            .from(t)
            .where(scoped(scope).where(t, and(eq(t.status, 'active'), ne(t.id, id))));
          if (others.length > 0) {
            const otherVersions = await tx
              .select({
                componentId: payrollComponentVersions.componentId,
                formula: payrollComponentVersions.formula,
              })
              .from(payrollComponentVersions)
              .where(
                scoped(scope).where(
                  payrollComponentVersions,
                  inArray(
                    payrollComponentVersions.componentId,
                    others.map((other) => other.id),
                  ),
                ),
              );
            const usedBy = new Map<string, Set<string>>();
            for (const version of otherVersions) {
              if (version.formula === null || version.formula.trim() === '') continue;
              const set = usedBy.get(version.componentId) ?? new Set<string>();
              for (const code of formulaNames(parseFormula(version.formula)).components.keys()) {
                set.add(code);
              }
              usedBy.set(version.componentId, set);
            }
            for (const other of others) {
              deps.set(other.code, [...(usedBy.get(other.id) ?? new Set<string>())]);
            }
          }
          const cycle = findCycle(deps);
          if (cycle !== null && cycle.includes(row.code)) {
            throw new FormulaError(0, `Formula cycle: ${cycle.join(' -> ')}`);
          }
        }
        const now = new Date();
        if (latest.effectiveTo === null || latest.effectiveTo > body.effectiveFrom) {
          await tx
            .update(payrollComponentVersions)
            .set({ effectiveTo: body.effectiveFrom, updatedAt: now })
            .where(
              scoped(scope).where(
                payrollComponentVersions,
                eq(payrollComponentVersions.id, latest.id),
              ),
            );
        }
        const inserted = await tx
          .insert(payrollComponentVersions)
          .values({
            ...scope,
            componentId: row.id,
            effectiveFrom: body.effectiveFrom,
            effectiveTo: null,
            formula: blankToNull(body.formula),
            params: body.params,
            createdBy: actor.id,
          })
          .returning();
        const newVersion = inserted[0];
        if (newVersion === undefined) throw new Error('payroll version insert returned no row');
        const [updated] = await tx
          .update(t)
          .set({ version: row.version + 1, updatedAt: now })
          .where(where)
          .returning();
        if (updated === undefined) throw new Error('payroll component update returned no row');
        await this.audit.record(tx, {
          action: 'payroll.component_version.created',
          entityType: 'payroll_components',
          entityId: id,
          after: versionDto(newVersion),
        });
        const allVersions = await tx
          .select()
          .from(payrollComponentVersions)
          .where(
            scoped(scope).where(
              payrollComponentVersions,
              eq(payrollComponentVersions.componentId, id),
            ),
          );
        const purposes = await this.linkPurposes(tx, scope, id);
        return componentDto(updated, allVersions, purposes);
      },
    );
  }

  /** Active components with the version in force on asOf (components with none are left out), and the tables in force. For the test calculation and F30. */
  async inForce(
    tx: DbTransaction,
    scope: TxScope,
    asOf: string,
  ): Promise<{ components: CalcComponent[]; tables: CalcTable[] }> {
    const active = await tx
      .select()
      .from(payrollComponents)
      .where(scoped(scope).where(payrollComponents, eq(payrollComponents.status, 'active')))
      .orderBy(asc(payrollComponents.sort), asc(sql`lower(${payrollComponents.code})`));
    const versions =
      active.length === 0
        ? []
        : await tx
            .select()
            .from(payrollComponentVersions)
            .where(
              scoped(scope).where(
                payrollComponentVersions,
                and(
                  inArray(
                    payrollComponentVersions.componentId,
                    active.map((component) => component.id),
                  ),
                  lte(payrollComponentVersions.effectiveFrom, asOf),
                  or(
                    isNull(payrollComponentVersions.effectiveTo),
                    gt(payrollComponentVersions.effectiveTo, asOf),
                  ),
                ),
              ),
            );
    const versionOf = new Map<string, PayrollComponentVersionRow>();
    for (const version of versions) {
      if (!versionOf.has(version.componentId)) versionOf.set(version.componentId, version);
    }
    const components: CalcComponent[] = [];
    for (const component of active) {
      const version = versionOf.get(component.id);
      if (version === undefined) continue;
      components.push({
        id: component.id,
        code: component.code,
        kind: component.kind,
        calc: component.calc,
        version: {
          id: version.id,
          formula: version.formula,
          params: version.params,
          isExample: version.isExample,
        },
      });
    }
    const tableRows = await tx
      .select()
      .from(payrollTables)
      .where(
        scoped(scope).where(
          payrollTables,
          and(
            lte(payrollTables.effectiveFrom, asOf),
            or(isNull(payrollTables.effectiveTo), gt(payrollTables.effectiveTo, asOf)),
          ),
        ),
      );
    const tables: CalcTable[] = tableRows.map((table) => ({
      key: table.key,
      dimension: table.dimension,
      rows: table.rows,
      isExample: table.isExample,
    }));
    return { components, tables };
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
    if (actor.kind !== 'user') throw forbidden('no_permission');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => {
          try {
            return { status, response: await work(tx, scope, actor) };
          } catch (error) {
            asPayrollError(error);
          }
        },
      );
      return done.response;
    });
  }

  private async activeCodes(
    tx: DbTransaction,
    scope: TxScope,
    excludeId?: string,
  ): Promise<Set<string>> {
    const condition =
      excludeId === undefined
        ? eq(payrollComponents.status, 'active')
        : and(eq(payrollComponents.status, 'active'), ne(payrollComponents.id, excludeId));
    const rows = await tx
      .select({ code: payrollComponents.code })
      .from(payrollComponents)
      .where(scoped(scope).where(payrollComponents, condition));
    return new Set(rows.map((row) => row.code));
  }

  private async tableKeys(tx: DbTransaction, scope: TxScope): Promise<Set<string>> {
    const rows = await tx
      .selectDistinct({ key: payrollTables.key })
      .from(payrollTables)
      .where(scoped(scope).where(payrollTables));
    return new Set(rows.map((row) => row.key));
  }

  private async linkPurposes(
    tx: DbTransaction,
    scope: TxScope,
    componentId: string,
  ): Promise<Set<string>> {
    const links = await tx
      .select({ purpose: glAccountLinks.purpose })
      .from(glAccountLinks)
      .where(
        scoped(scope).where(
          glAccountLinks,
          and(
            eq(glAccountLinks.ownerType, 'payroll_component'),
            eq(glAccountLinks.ownerId, componentId),
          ),
        ),
      );
    return new Set(links.map((link) => link.purpose));
  }
}
