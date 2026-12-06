// MasterDataService: Settings edits of the tenant's tax codes and payment terms (F1-Q49). Both lists are
// tenant-level (ADR 0027 section 6). Every write runs in withTx, so the row trigger audits it, and records a domain
// event naming what changed.
// - Tax codes: a code is a series of dated periods. A change closes the last period on day D (today or later, in
//   Asia/Kathmandu) and adds a period from D; retiring closes the last period. No period is ever edited or deleted,
//   so a document keeps the period row it was priced with (rules and their tests: tax-code-periods.ts).
// - Payment terms: days are fixed at creation, because sales orders, vendor bills and purchase requests read them
//   from the term. The name can be corrected; a term is retired (no longer offered) or restored, never deleted.
import {
  type CreateSalesLineDefaultBody,
  type UpdateSalesLineDefaultBody,
  type CreateSalesLineTitleBody,
  type UpdateSalesLineTitleBody,
  type AdminPaymentTerm,
  type AdminTaxCode,
  type CancelTaxCodeChangeBody,
  type ChangeTaxCodeBody,
  type CreatePaymentTermBody,
  type CreateTaxCodeBody,
  percentToBasisPoints,
  type RetireTaxCodeBody,
  TAX_RATE_KIND_MESSAGE,
  taxRateFitsKind,
  formatHsCode,
  type AdminUnit,
  type CreateUnitBody,
  type UpdateUnitBody,
  type AdminHsCode,
  type CreateHsCodeBody,
  type UpdateHsCodeBody,
  type UpdatePaymentTermBody,
} from '@bos/contracts';
import {
  salesLineDefaults,
  salesLineTitles,
  salesLineSuggestions,
  hsCodes,
  salesUnits,
  paymentTerms,
  taxCodes,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { withTx } from '../../../platform/db/tx';
import { MasterDataCaller } from './master-data.caller';
import { kathmanduDay } from './reference.types';
import {
  type PeriodRefusal,
  planTaxCodeChange,
  planTaxCodeChangeCancel,
  planTaxCodeRetire,
  STALE_TAX_CODE_MESSAGE,
  summariseTaxCodes,
  type TaxCodePeriodRow,
} from './tax-code-periods';

function toUnit(row: typeof salesUnits.$inferSelect): AdminUnit {
  return {
    id: row.id,
    code: row.code,
    createdAt: row.createdAt.toISOString(),
    version: row.version,
  };
}

function toHsCode(row: typeof hsCodes.$inferSelect): AdminHsCode {
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    display: formatHsCode(row.code),
    createdAt: row.createdAt.toISOString(),
    version: row.version,
  };
}

const periodColumns = {
  id: taxCodes.id,
  code: taxCodes.code,
  name: taxCodes.name,
  kind: taxCodes.kind,
  rateBp: taxCodes.rateBp,
  creditable: taxCodes.creditable,
  effectiveFrom: taxCodes.effectiveFrom,
  effectiveTo: taxCodes.effectiveTo,
  version: taxCodes.version,
};

const termColumns = {
  id: paymentTerms.id,
  code: paymentTerms.code,
  name: paymentTerms.name,
  netDays: paymentTerms.netDays,
  isActive: paymentTerms.isActive,
  version: paymentTerms.version,
};

type TermRow = {
  id: string;
  code: string;
  name: string;
  netDays: number;
  isActive: boolean;
  version: number;
};

const toTerm = (row: TermRow): AdminPaymentTerm => ({
  id: row.id,
  code: row.code,
  name: row.name,
  netDays: row.netDays,
  retired: !row.isActive,
  version: row.version,
});

/** The Postgres error code under a driver or Drizzle wrapper. */
function pgError(error: unknown): { code?: string; constraint?: string } {
  const e = error as { code?: unknown; constraint?: unknown; cause?: unknown } | null;
  const source = typeof e?.code === 'string' ? e : (e?.cause as typeof e);
  return {
    ...(typeof source?.code === 'string' ? { code: source.code } : {}),
    ...(typeof source?.constraint === 'string' ? { constraint: source.constraint } : {}),
  };
}

function referenceConflict(error: unknown): unknown {
  return pgError(error).code === '23505'
    ? new ConflictException({ code: 'conflict', message: 'The reference code already exists' })
    : error;
}

function refused(refusal: PeriodRefusal): Error {
  const body = {
    code:
      refusal.status === 404 ? 'not_found' : refusal.status === 409 ? 'conflict' : 'bad_request',
    message: refusal.message,
  };
  if (refusal.status === 404) return new NotFoundException(body);
  if (refusal.status === 409) return new ConflictException(body);
  return new BadRequestException(body);
}

const codeTaken = (code: string) =>
  new ConflictException({ code: 'conflict', message: `The tax code ${code} already exists.` });

const termNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Payment term not found' });

@Injectable()
export class MasterDataService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: MasterDataCaller,
  ) {}

  /** 403 unless the caller may edit finance settings; the routes call it before parsing the body. */
  assertEditor(): void {
    this.caller.assertEditor();
  }

  /** Today in Asia/Kathmandu: the first day a change or retirement may take effect. */
  protected today(): string {
    return kathmanduDay(new Date());
  }

  // ------------------------------------------------------------------------------------------- tax codes

  /** Every code with every period (past, in force and scheduled, retired ones included). */
  async listTaxCodes(): Promise<AdminTaxCode[]> {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select(periodColumns)
      .from(taxCodes)
      .where(eq(taxCodes.tenantId, scope.tenantId))
      .orderBy(asc(taxCodes.code), asc(taxCodes.effectiveFrom));
    return summariseTaxCodes(rows, this.today());
  }

  /** 201 with the new code. 409 when the code already exists; 400 for a start before today. */
  async createTaxCode(body: CreateTaxCodeBody): Promise<AdminTaxCode> {
    this.caller.assertEditor();
    const today = this.today();
    if (body.effectiveFrom < today) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'A new tax code cannot start before today.',
      });
    }
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const existing = await this.periods(tx, scope.tenantId, body.code);
        if (existing.length > 0) throw codeTaken(body.code);
        const [created] = await tx
          .insert(taxCodes)
          .values({
            tenantId: scope.tenantId,
            code: body.code,
            name: body.name,
            kind: body.kind,
            rateBp: percentToBasisPoints(body.rate),
            creditable: body.creditable,
            effectiveFrom: body.effectiveFrom,
            effectiveTo: null,
          })
          .returning({ id: taxCodes.id });
        await this.audit.record(tx, {
          action: 'tax_code.created',
          entityType: 'tax_codes',
          entityId: created!.id,
          after: { ...body },
        });
        return this.codeSummary(tx, scope.tenantId, body.code, today);
      });
    } catch (error) {
      // Two people adding the same code at once: the second open-ended period overlaps the first.
      if (pgError(error).code === '23P01') throw codeTaken(body.code);
      throw error;
    }
  }

  /** 201 with the code: a new period from `effectiveFrom`, the last period closed that day. */
  async changeTaxCode(code: string, body: ChangeTaxCodeBody): Promise<AdminTaxCode> {
    this.caller.assertEditor();
    const today = this.today();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const periods = await this.periods(tx, scope.tenantId, code, true);
        const plan = planTaxCodeChange(periods, {
          effectiveFrom: body.effectiveFrom,
          expectedPeriodId: body.expectedPeriodId,
          expectedVersion: body.expectedVersion,
          today,
        });
        if (!plan.ok) throw refused(plan);
        const latest = periods.find((p) => p.id === plan.close.id)!;
        const rateBp = percentToBasisPoints(body.rate);
        if (!taxRateFitsKind(latest.kind, rateBp)) {
          throw new BadRequestException({ code: 'bad_request', message: TAX_RATE_KIND_MESSAGE });
        }
        await updateVersioned(tx, taxCodes, plan.close.id, plan.close.version, {
          effectiveTo: plan.close.effectiveTo,
          updatedAt: new Date(),
        });
        const [added] = await tx
          .insert(taxCodes)
          .values({
            tenantId: scope.tenantId,
            code: latest.code,
            name: body.name,
            kind: latest.kind,
            rateBp,
            creditable: body.creditable,
            effectiveFrom: body.effectiveFrom,
            effectiveTo: null,
          })
          .returning({ id: taxCodes.id });
        await this.audit.record(tx, {
          action: 'tax_code.changed',
          entityType: 'tax_codes',
          entityId: added!.id,
          before: {
            periodId: latest.id,
            name: latest.name,
            rateBp: latest.rateBp,
            creditable: latest.creditable,
            effectiveFrom: latest.effectiveFrom,
          },
          after: {
            code: latest.code,
            name: body.name,
            rateBp,
            creditable: body.creditable,
            effectiveFrom: body.effectiveFrom,
          },
        });
        return this.codeSummary(tx, scope.tenantId, code, today);
      });
    } catch (error) {
      if (pgError(error).code === '23P01') {
        throw new ConflictException({
          code: 'conflict',
          message: 'This tax code changed at the same time. Reload the page and try again.',
        });
      }
      throw error;
    }
  }

  /** 200 with the code, its scheduled change removed: the period before it is open-ended again (R-44). */
  async cancelTaxCodeChange(code: string, body: CancelTaxCodeChangeBody): Promise<AdminTaxCode> {
    this.caller.assertEditor();
    const today = this.today();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const periods = await this.periods(tx, scope.tenantId, code, true);
        const plan = planTaxCodeChangeCancel(periods, { ...body, today });
        if (!plan.ok) throw refused(plan);
        const removed = periods.find((p) => p.id === plan.remove.id)!;
        // Delete first: tax_codes_no_overlap is not deferrable, so the earlier period reopens only after.
        const deleted = await tx
          .delete(taxCodes)
          .where(
            and(
              eq(taxCodes.tenantId, scope.tenantId),
              eq(taxCodes.id, plan.remove.id),
              eq(taxCodes.version, plan.remove.version),
            ),
          )
          .returning({ id: taxCodes.id });
        if (deleted.length === 0) {
          throw new ConflictException({ code: 'conflict', message: STALE_TAX_CODE_MESSAGE });
        }
        await updateVersioned(tx, taxCodes, plan.reopen.id, plan.reopen.version, {
          effectiveTo: null,
          updatedAt: new Date(),
        });
        await this.audit.record(tx, {
          action: 'tax_code.change_cancelled',
          entityType: 'tax_codes',
          entityId: plan.remove.id,
          before: {
            code,
            periodId: removed.id,
            name: removed.name,
            rateBp: removed.rateBp,
            creditable: removed.creditable,
            effectiveFrom: removed.effectiveFrom,
          },
          after: { code, reopenedPeriodId: plan.reopen.id, effectiveTo: null },
        });
        return this.codeSummary(tx, scope.tenantId, code, today);
      });
    } catch (error) {
      if (pgError(error).code === '23503') {
        throw new ConflictException({
          code: 'conflict',
          message: 'A document already uses the new rate, so the change cannot be cancelled.',
        });
      }
      if (pgError(error).code === '23P01') {
        throw new ConflictException({
          code: 'conflict',
          message: 'This tax code changed at the same time. Reload the page and try again.',
        });
      }
      throw error;
    }
  }

  /** 200 with the code, closed from `effectiveTo`: from that day it is not offered or priced. */
  async retireTaxCode(code: string, body: RetireTaxCodeBody): Promise<AdminTaxCode> {
    this.caller.assertEditor();
    const today = this.today();
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const periods = await this.periods(tx, scope.tenantId, code, true);
      const plan = planTaxCodeRetire(periods, {
        effectiveTo: body.effectiveTo,
        expectedPeriodId: body.expectedPeriodId,
        expectedVersion: body.expectedVersion,
        today,
      });
      if (!plan.ok) throw refused(plan);
      await updateVersioned(tx, taxCodes, plan.close.id, plan.close.version, {
        effectiveTo: plan.close.effectiveTo,
        updatedAt: new Date(),
      });
      await this.audit.record(tx, {
        action: 'tax_code.retired',
        entityType: 'tax_codes',
        entityId: plan.close.id,
        before: { code, effectiveTo: null },
        after: { code, effectiveTo: plan.close.effectiveTo },
      });
      return this.codeSummary(tx, scope.tenantId, code, today);
    });
  }

  /** Every period of one code in this tenant, oldest first; `lock` holds them for the rest of the transaction. */
  private async periods(
    tx: DbTransaction,
    tenantId: string,
    code: string,
    lock = false,
  ): Promise<TaxCodePeriodRow[]> {
    const query = tx
      .select(periodColumns)
      .from(taxCodes)
      .where(and(eq(taxCodes.tenantId, tenantId), eq(taxCodes.code, code)))
      .orderBy(asc(taxCodes.effectiveFrom));
    return lock ? query.for('update') : query;
  }

  private async codeSummary(
    tx: DbTransaction,
    tenantId: string,
    code: string,
    today: string,
  ): Promise<AdminTaxCode> {
    const [summary] = summariseTaxCodes(await this.periods(tx, tenantId, code), today);
    return summary!;
  }

  // --------------------------------------------------------------------------------------- payment terms

  /** Every term, retired ones included, shortest first. */
  async listPaymentTerms(): Promise<AdminPaymentTerm[]> {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select(termColumns)
      .from(paymentTerms)
      .where(eq(paymentTerms.tenantId, scope.tenantId))
      .orderBy(asc(paymentTerms.netDays), asc(paymentTerms.code));
    return rows.map(toTerm);
  }

  /** 201 with the new term. 409 when its code or name is already used. */
  async createPaymentTerm(body: CreatePaymentTermBody): Promise<AdminPaymentTerm> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        await this.assertNameFree(tx, scope.tenantId, body.name);
        const [created] = await tx
          .insert(paymentTerms)
          .values({
            tenantId: scope.tenantId,
            code: body.code,
            name: body.name,
            netDays: body.netDays,
            isActive: true,
          })
          .returning(termColumns);
        await this.audit.record(tx, {
          action: 'payment_term.created',
          entityType: 'payment_terms',
          entityId: created!.id,
          after: { ...body },
        });
        return toTerm(created!);
      });
    } catch (error) {
      const pg = pgError(error);
      if (pg.code === '23505' && pg.constraint === 'payment_terms_tenant_code_unique') {
        throw new ConflictException({
          code: 'conflict',
          message: `The payment term code ${body.code} already exists.`,
        });
      }
      throw error;
    }
  }

  /** 200 with the term. 404 unknown, 409 stale version or a name already used. */
  async updatePaymentTerm(id: string, body: UpdatePaymentTermBody): Promise<AdminPaymentTerm> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const [current] = await tx
        .select(termColumns)
        .from(paymentTerms)
        .where(and(eq(paymentTerms.tenantId, scope.tenantId), eq(paymentTerms.id, id)))
        .for('update');
      if (current === undefined) throw termNotFound();
      const set: Partial<typeof paymentTerms.$inferInsert> = { updatedAt: new Date() };
      if (body.name !== undefined) {
        await this.assertNameFree(tx, scope.tenantId, body.name, id);
        set.name = body.name;
      }
      if (body.retired !== undefined) set.isActive = !body.retired;
      const updated = await updateVersioned(tx, paymentTerms, id, body.expectedVersion, set);
      await this.audit.record(tx, {
        action: 'payment_term.updated',
        entityType: 'payment_terms',
        entityId: id,
        before: { name: current.name, retired: !current.isActive },
        after: { name: updated.name, retired: !updated.isActive },
      });
      return toTerm(updated);
    });
  }

  /** Two terms with one name could not be told apart in the pick-list (names compare without case). */
  private async assertNameFree(
    tx: DbTransaction,
    tenantId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const [clash] = await tx
      .select({ id: paymentTerms.id })
      .from(paymentTerms)
      .where(
        and(
          eq(paymentTerms.tenantId, tenantId),
          sql`lower(btrim(${paymentTerms.name})) = lower(btrim(${name}))`,
          exceptId === undefined ? undefined : ne(paymentTerms.id, exceptId),
        ),
      )
      .limit(1);
    if (clash !== undefined) {
      throw new ConflictException({
        code: 'conflict',
        message: `A payment term named "${name}" already exists.`,
      });
    }
  }

  async listUnits(): Promise<AdminUnit[]> {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select()
      .from(salesUnits)
      .where(eq(salesUnits.tenantId, scope.tenantId))
      .orderBy(desc(salesUnits.createdAt), desc(salesUnits.id));
    return rows.map(toUnit);
  }

  async createUnit(body: CreateUnitBody): Promise<AdminUnit> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .insert(salesUnits)
          .values({ tenantId: scope.tenantId, ...body })
          .returning();
        const created = toUnit(row!);
        await this.audit.record(tx, {
          action: 'sales_unit.created',
          entityType: 'sales_units',
          entityId: created.id,
          after: created,
        });
        return created;
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async updateUnit(id: string, body: UpdateUnitBody): Promise<AdminUnit> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(salesUnits)
          .where(and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.id, id)))
          .for('update');
        if (!row)
          throw new NotFoundException({ code: 'not_found', message: 'Reference code not found' });
        const set: Partial<typeof salesUnits.$inferInsert> = { updatedAt: new Date() };
        if (body.code !== undefined) set.code = body.code;

        const updated = toUnit(
          await updateVersioned(tx, salesUnits, id, body.expectedVersion, set),
        );
        await this.audit.record(tx, {
          action: 'sales_unit.updated',
          entityType: 'sales_units',
          entityId: id,
          before: toUnit(row),
          after: updated,
        });
        return updated;
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async listHsCodes(): Promise<AdminHsCode[]> {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select()
      .from(hsCodes)
      .where(eq(hsCodes.tenantId, scope.tenantId))
      .orderBy(desc(hsCodes.createdAt), desc(hsCodes.id));
    return rows.map(toHsCode);
  }

  async createHsCode(body: CreateHsCodeBody): Promise<AdminHsCode> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .insert(hsCodes)
          .values({ tenantId: scope.tenantId, ...body })
          .returning();
        const created = toHsCode(row!);
        await this.audit.record(tx, {
          action: 'hs_code.created',
          entityType: 'hs_codes',
          entityId: created.id,
          after: created,
        });
        return created;
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async updateHsCode(id: string, body: UpdateHsCodeBody): Promise<AdminHsCode> {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(hsCodes)
          .where(and(eq(hsCodes.tenantId, scope.tenantId), eq(hsCodes.id, id)))
          .for('update');
        if (!row)
          throw new NotFoundException({ code: 'not_found', message: 'Reference code not found' });
        const set: Partial<typeof hsCodes.$inferInsert> = { updatedAt: new Date() };
        if (body.code !== undefined) set.code = body.code;
        if (body.description !== undefined) set.description = body.description;
        const updated = toHsCode(await updateVersioned(tx, hsCodes, id, body.expectedVersion, set));
        await this.audit.record(tx, {
          action: 'hs_code.updated',
          entityType: 'hs_codes',
          entityId: id,
          before: toHsCode(row),
          after: updated,
        });
        return updated;
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async listSalesLineTitles() {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select()
      .from(salesLineTitles)
      .where(eq(salesLineTitles.tenantId, scope.tenantId))
      .orderBy(desc(salesLineTitles.createdAt), desc(salesLineTitles.id));
    return rows.map(({ tenantId, updatedAt, ...row }) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async createSalesLineTitle(body: CreateSalesLineTitleBody) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .insert(salesLineTitles)
          .values({ ...body, tenantId: scope.tenantId })
          .returning();
        const { tenantId, updatedAt, ...result } = row!;
        await this.audit.record(tx, {
          action: 'sales-line-titles.created',
          entityType: 'sales-line-titles',
          entityId: result.id,
          after: result,
        });
        return { ...result, createdAt: result.createdAt.toISOString() };
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async updateSalesLineTitle(id: string, body: UpdateSalesLineTitleBody) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const { expectedVersion, ...changes } = body;
        const [before] = await tx
          .select()
          .from(salesLineTitles)
          .where(and(eq(salesLineTitles.tenantId, scope.tenantId), eq(salesLineTitles.id, id)))
          .for('update');
        if (!before) throw new NotFoundException();
        const row = await updateVersioned(tx, salesLineTitles, id, expectedVersion, {
          ...changes,
          updatedAt: new Date(),
        });
        const { tenantId, updatedAt, ...result } = row;
        await this.audit.record(tx, {
          action: 'sales-line-titles.updated',
          entityType: 'sales-line-titles',
          entityId: result.id,
          after: result,
        });
        return { ...result, createdAt: result.createdAt.toISOString() };
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async listSalesLineDefaults() {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const rows = await this.db
      .select()
      .from(salesLineDefaults)
      .where(eq(salesLineDefaults.tenantId, scope.tenantId))
      .orderBy(desc(salesLineDefaults.createdAt), desc(salesLineDefaults.id));
    return rows.map(({ tenantId, updatedAt, ...row }) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async createSalesLineDefault(body: CreateSalesLineDefaultBody) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .insert(salesLineDefaults)
          .values({ ...body, tenantId: scope.tenantId })
          .returning();
        const { tenantId, updatedAt, ...result } = row!;
        await this.audit.record(tx, {
          action: 'sales-line-defaults.created',
          entityType: 'sales-line-defaults',
          entityId: result.id,
          after: result,
        });
        return { ...result, createdAt: result.createdAt.toISOString() };
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async updateSalesLineDefault(id: string, body: UpdateSalesLineDefaultBody) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const { expectedVersion, ...changes } = body;
        const [before] = await tx
          .select()
          .from(salesLineDefaults)
          .where(and(eq(salesLineDefaults.tenantId, scope.tenantId), eq(salesLineDefaults.id, id)))
          .for('update');
        if (!before) throw new NotFoundException();
        const row = await updateVersioned(tx, salesLineDefaults, id, expectedVersion, {
          title: changes.title ?? before.title,
          unit: changes.unit ?? before.unit,
          hsCode: changes.hsCode === undefined ? before.hsCode : changes.hsCode,
          updatedAt: new Date(),
        });
        const { tenantId, updatedAt, ...result } = row;
        await this.audit.record(tx, {
          action: 'sales-line-defaults.updated',
          entityType: 'sales-line-defaults',
          entityId: result.id,
          after: result,
        });
        return { ...result, createdAt: result.createdAt.toISOString() };
      });
    } catch (error) {
      throw referenceConflict(error);
    }
  }

  async deleteReference(
    name: 'salesUnits' | 'hsCodes' | 'salesLineTitles' | 'salesLineDefaults',
    id: string,
    version: number,
  ) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    const table = { salesUnits, hsCodes, salesLineTitles, salesLineDefaults }[name];
    await withTx(this.db, scope, actor, async (tx) => {
      const where = and(eq(table.tenantId, scope.tenantId), eq(table.id, id));
      const [before] = await tx.select().from(table).where(where).for('update');
      if (!before) throw new NotFoundException();
      if (before.version !== version)
        throw new ConflictException({ code: 'conflict', message: 'The catalog row has changed' });
      await tx.delete(table).where(where);
      await this.audit.record(tx, {
        action: name + '.deleted',
        entityType: name,
        entityId: id,
        before,
      });
    });
  }

  async listSuggestions() {
    this.caller.assertEditor();
    const { scope } = this.caller.current();
    const t = salesLineSuggestions;
    return this.db
      .select({ id: t.id, title: t.title, hsCode: t.hsCode, unit: t.unit, createdAt: t.createdAt })
      .from(t)
      .where(eq(t.tenantId, scope.tenantId))
      .orderBy(desc(t.createdAt), desc(t.id));
  }

  async resolveSuggestion(id: string, add: boolean) {
    this.caller.assertEditor();
    const { scope, actor } = this.caller.current();
    const tenantId = scope.tenantId;
    await withTx(this.db, scope, actor, async (tx) => {
      const where = and(
        eq(salesLineSuggestions.tenantId, tenantId),
        eq(salesLineSuggestions.id, id),
      );
      const [row] = await tx.select().from(salesLineSuggestions).where(where).for('update');
      if (!row) return;
      const { title, unit, hsCode } = row;
      if (add) {
        await tx.insert(salesLineTitles).values({ tenantId, title }).onConflictDoNothing();
        await tx.insert(salesUnits).values({ tenantId, code: unit }).onConflictDoNothing();
        if (hsCode)
          await tx
            .insert(hsCodes)
            .values({ tenantId, code: hsCode, description: title.slice(0, 300) })
            .onConflictDoNothing();
        await tx.execute(sql`INSERT INTO app.sales_line_defaults (tenant_id,title,unit,hs_code)
          VALUES (${tenantId},${title},${unit},${hsCode})
          ON CONFLICT (tenant_id,lower(title)) DO UPDATE SET title=excluded.title,
          unit=excluded.unit,hs_code=excluded.hs_code,updated_at=now(),version=sales_line_defaults.version+1`);
      }
      await tx.delete(salesLineSuggestions).where(where);
      await this.audit.record(tx, {
        action: add ? 'sales_line_suggestion.added' : 'sales_line_suggestion.cleared',
        entityType: 'sales_line_suggestions',
        entityId: id,
        before: row,
      });
    });
  }
}
