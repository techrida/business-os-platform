import {
  VatReturnFiguresSchema,
  type AmendTaxReturnBody,
  type FileTaxReturnBody,
  type OpenTaxReturnBody,
  type TaxReturnDto,
  type TaxReturnExportQuery,
  type TaxReturnListQuery,
  type VersionBody,
} from '@bos/contracts';
import {
  documentVersions,
  documents,
  fiscalPeriods,
  postingEvents,
  scoped,
  taxReturns,
  type TaxReturnRow,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { GlPosterService } from '../../gl/engine/gl-poster.service';
import { kathmanduDay } from '../../invoices/invoice-support';
import { LedgerService } from '../../ledger/ledger.service';
import { TaxReturnReader } from './tax-return.reader';
import { TaxReturnsCaller } from './tax-returns.caller';
import { ZERO_VAT_FIGURES } from './vat-figures';

export const TAX_RETURN_ERROR_CODES = {
  TAX_RETURN_EXISTS: HttpStatus.CONFLICT,
  TAX_RETURN_UNPOSTED_EVENTS: HttpStatus.CONFLICT,
  vat_filing_disabled: HttpStatus.CONFLICT,
  TAX_RETURN_NOT_PREPARED: HttpStatus.CONFLICT,
  TAX_PAYMENT_EXCEEDS_LIABILITY: HttpStatus.CONFLICT,
  TAX_RETURN_PROOF_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  decided_on_in_future: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type TaxReturnErrorCode = keyof typeof TAX_RETURN_ERROR_CODES;
export class TaxReturnError extends HttpException {
  constructor(
    readonly code: TaxReturnErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, TAX_RETURN_ERROR_CODES[code]);
  }
}

export const TAX_RETURNS_CLOCK = Symbol('TAX_RETURNS_CLOCK');
export const TAX_RETURN_AUDIT_ENTITY = 'tax_returns';

const notFound = (message = 'Tax return not found') =>
  new NotFoundException({ code: 'not_found', message });
const staleVersion = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This return was changed by someone else. Reload the page.',
  });
const invalidTransition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });
const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

function userOf(actor: Actor): string {
  if (actor.kind !== 'user') throw forbidden();
  return actor.id;
}

@Injectable()
export class TaxReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: TaxReturnsCaller,
    private readonly reader: TaxReturnReader,
    private readonly ledger: LedgerService,
    private readonly poster: GlPosterService,
    @Optional() @Inject(TAX_RETURNS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: TaxReturnListQuery): Promise<{ rows: TaxReturnDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user' || principal.orgKind !== 'staff') throw forbidden();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filters = [
          query.kind !== undefined ? eq(taxReturns.kind, query.kind) : undefined,
          query.status !== undefined ? eq(taxReturns.status, query.status) : undefined,
          query.fiscalPeriodId !== undefined
            ? eq(taxReturns.fiscalPeriodId, query.fiscalPeriodId)
            : undefined,
          query.fiscalYearId !== undefined
            ? eq(fiscalPeriods.fiscalYearId, query.fiscalYearId)
            : undefined,
        ];
        const rows = await tx
          .select({ row: taxReturns })
          .from(taxReturns)
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, taxReturns.tenantId),
              eq(fiscalPeriods.organizationId, taxReturns.organizationId),
              eq(fiscalPeriods.id, taxReturns.fiscalPeriodId),
            ),
          )
          .where(scoped(scope).where(taxReturns, and(...filters)))
          .orderBy(desc(fiscalPeriods.startDate), desc(taxReturns.revision), desc(taxReturns.id))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ total: count() })
          .from(taxReturns)
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, taxReturns.tenantId),
              eq(fiscalPeriods.organizationId, taxReturns.organizationId),
              eq(fiscalPeriods.id, taxReturns.fiscalPeriodId),
            ),
          )
          .where(scoped(scope).where(taxReturns, and(...filters)));
        return {
          rows: await this.reader.toDtos(
            tx,
            scope,
            rows.map((r) => r.row),
            false,
          ),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string, _query: TaxReturnExportQuery): Promise<TaxReturnDto> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user' || principal.orgKind !== 'staff') throw forbidden();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select()
          .from(taxReturns)
          .where(scoped(scope).where(taxReturns, eq(taxReturns.id, id)));
        if (row === undefined) throw notFound();
        return (await this.reader.toDtos(tx, scope, [row], true))[0]!;
      },
      READ_ONLY,
    );
  }

  async exportReturn(id: string): Promise<TaxReturnDto> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user' || principal.orgKind !== 'staff') throw forbidden();
    return withTx(this.db, scope, actor, async (tx) => {
      const [row] = await tx
        .select()
        .from(taxReturns)
        .where(scoped(scope).where(taxReturns, eq(taxReturns.id, id)));
      if (row === undefined) throw notFound();
      await this.audit.record(tx, {
        action: 'tax.return.exported',
        entityType: TAX_RETURN_AUDIT_ENTITY,
        entityId: id,
        after: { revision: row.revision, status: row.status },
      });
      return (await this.reader.toDtos(tx, scope, [row], true))[0]!;
    });
  }

  open(body: OpenTaxReturnBody, idempotencyKey: string): Promise<TaxReturnDto> {
    return this.command('tax.return.open', idempotencyKey, null, body, 201, async (tx, scope) => {
      const period = await this.reader.period(tx, scope, body.fiscalPeriodId);
      if (period === undefined) throw notFound('Fiscal period not found');
      const [existing] = await tx
        .select({ id: taxReturns.id })
        .from(taxReturns)
        .where(
          scoped(scope).where(
            taxReturns,
            and(eq(taxReturns.kind, body.kind), eq(taxReturns.fiscalPeriodId, period.id)),
          ),
        )
        .orderBy(desc(taxReturns.revision))
        .limit(1);
      if (existing !== undefined) {
        throw new TaxReturnError('TAX_RETURN_EXISTS', 'A return for this period already exists', {
          taxReturnId: existing.id,
        });
      }
      let row: TaxReturnRow;
      try {
        const [inserted] = await tx.transaction((sp) =>
          sp
            .insert(taxReturns)
            .values({
              ...scope,
              kind: body.kind,
              fiscalPeriodId: period.id,
              revision: 1,
              status: 'draft',
              figures: ZERO_VAT_FIGURES,
            })
            .returning(),
        );
        if (inserted === undefined) throw new Error('tax return insert returned no row');
        row = inserted;
      } catch (error) {
        const pg = error as {
          cause?: { code?: string; constraint?: string };
          code?: string;
          constraint?: string;
        };
        if (
          (pg.cause?.code ?? pg.code) === '23505' &&
          (pg.cause?.constraint ?? pg.constraint) ===
            'tax_returns_tenant_org_kind_period_revision_unique'
        ) {
          const [winner] = await tx
            .select({ id: taxReturns.id })
            .from(taxReturns)
            .where(
              scoped(scope).where(
                taxReturns,
                and(eq(taxReturns.kind, body.kind), eq(taxReturns.fiscalPeriodId, period.id)),
              ),
            )
            .orderBy(desc(taxReturns.revision))
            .limit(1);
          throw new TaxReturnError('TAX_RETURN_EXISTS', 'A return for this period already exists', {
            taxReturnId: winner?.id ?? '',
          });
        }
        throw error;
      }
      await this.audit.record(tx, {
        action: 'tax.return.opened',
        entityType: TAX_RETURN_AUDIT_ENTITY,
        entityId: row.id,
        after: { kind: body.kind, fiscalPeriodId: period.id, revision: 1 },
      });
      return (await this.reader.toDtos(tx, scope, [row], true))[0]!;
    });
  }

  prepare(id: string, body: VersionBody, idempotencyKey: string): Promise<TaxReturnDto> {
    return this.command(
      'tax.return.prepare',
      idempotencyKey,
      id,
      body,
      200,
      async (tx, scope, actor) => {
        const user = userOf(actor);
        const { row } = await this.lockRevisions(tx, scope, id);
        if (row.version !== body.expectedVersion) throw staleVersion();
        if (row.status !== 'draft' && row.status !== 'prepared') {
          throw invalidTransition(`A ${row.status} return cannot be prepared`);
        }
        const period = await this.reader.period(tx, scope, row.fiscalPeriodId);
        if (period === undefined) throw notFound('Fiscal period not found');
        if ((await this.reader.booksState(tx, scope)) !== 'setup') {
          const unposted = await this.poster.unpostedCount(tx, scope, {
            from: period.startDate,
            to: period.endDate,
          });
          if (unposted > 0) {
            throw new TaxReturnError(
              'TAX_RETURN_UNPOSTED_EVENTS',
              'Some documents of this period are not in the books yet',
              { count: unposted },
            );
          }
        }
        const figures = await this.reader.figures(tx, scope, period);
        const now = this.clock();
        const updated = await updateVersioned(tx, taxReturns, row.id, body.expectedVersion, {
          status: 'prepared',
          figures,
          preparedBy: user,
          preparedAt: now,
          updatedAt: now,
        });
        await this.audit.record(tx, {
          action: 'tax.return.prepared',
          entityType: TAX_RETURN_AUDIT_ENTITY,
          entityId: row.id,
          before: { status: row.status },
          after: {
            status: 'prepared',
            outputVatNpr: figures.outputVatNpr,
            inputVatNpr: figures.inputVatNpr,
            netPayableNpr: figures.netPayableNpr,
          },
        });
        return (await this.reader.toDtos(tx, scope, [updated], true))[0]!;
      },
    );
  }

  file(id: string, body: FileTaxReturnBody, idempotencyKey: string): Promise<TaxReturnDto> {
    return this.command(
      'tax.return.file',
      idempotencyKey,
      id,
      body,
      200,
      async (tx, scope, actor) => {
        const user = userOf(actor);
        const { row, all } = await this.lockRevisions(tx, scope, id);
        if (row.version !== body.expectedVersion) throw staleVersion();
        if ((await readSetting(tx, scope, 'tax.vat_filing_enabled')).value !== true) {
          throw new TaxReturnError('vat_filing_disabled', 'Filing VAT returns is switched off');
        }
        if (row.status === 'draft') {
          throw new TaxReturnError('TAX_RETURN_NOT_PREPARED', 'Prepare the return first');
        }
        if (row.status === 'filed' || row.status === 'amended') {
          throw invalidTransition(`A ${row.status} return cannot be filed again`);
        }
        if (body.filedOn > kathmanduDay(this.clock())) {
          throw new TaxReturnError('decided_on_in_future', 'The filing date cannot be after today');
        }
        const [doc] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              scoped(scope).where(documents, eq(documents.id, body.proofDocumentId)),
              eq(documents.ownerType, 'tax_return'),
              eq(documents.ownerId, row.id),
              isNull(documents.removedAt),
            ),
          )
          .limit(1);
        if (doc === undefined || !(await this.allClean(tx, scope, [doc.id]))) {
          throw new TaxReturnError('TAX_RETURN_PROOF_REQUIRED', 'Attach the filing proof');
        }
        const now = this.clock();
        const updated = await updateVersioned(tx, taxReturns, row.id, body.expectedVersion, {
          status: 'filed',
          filedOn: body.filedOn,
          filedBy: user,
          filingReference: body.filingReference,
          proofDocumentId: doc.id,
          updatedAt: now,
        });
        const prev = all.find((r) => r.status === 'filed' && r.revision < row.revision);
        if (prev !== undefined) {
          await updateVersioned(tx, taxReturns, prev.id, prev.version, {
            status: 'amended',
            updatedAt: now,
          });
          const [filedEvent] = await tx
            .select({ id: postingEvents.id })
            .from(postingEvents)
            .where(
              scoped(scope).where(
                postingEvents,
                and(
                  eq(postingEvents.sourceType, 'tax_return'),
                  eq(postingEvents.sourceId, prev.id),
                  eq(postingEvents.event, 'finance.tax_return.filed'),
                ),
              ),
            )
            .limit(1);
          if (filedEvent !== undefined) {
            await this.ledger.recordPosting(tx, scope, actor, {
              eventType: 'finance.tax_return.reversed',
              sourceType: 'tax_return',
              sourceId: prev.id,
              accountingDate: body.filedOn,
              documentDate: body.filedOn,
              currency: 'NPR',
              fxRate: '1',
              fxSource: null,
              fxDate: null,
              components: [],
              reverses: {
                sourceType: 'tax_return',
                sourceId: prev.id,
                eventType: 'finance.tax_return.filed',
              },
            });
          }
        }
        const figures = VatReturnFiguresSchema.parse(updated.figures);
        const period = await this.reader.period(tx, scope, row.fiscalPeriodId);
        const periodName = period?.name ?? '';
        const memo = `VAT return ${periodName} revision ${row.revision}`;
        const components = [
          ...(new Dec(figures.outputVatNpr).gt(0)
            ? [
                {
                  key: 'output_vat',
                  amount: figures.outputVatNpr,
                  amountNpr: figures.outputVatNpr,
                  memo,
                },
              ]
            : []),
          ...(new Dec(figures.inputVatNpr).gt(0)
            ? [
                {
                  key: 'input_vat',
                  amount: figures.inputVatNpr,
                  amountNpr: figures.inputVatNpr,
                  memo,
                },
              ]
            : []),
        ];
        if (components.length > 0) {
          await this.ledger.recordPosting(tx, scope, actor, {
            eventType: 'finance.tax_return.filed',
            sourceType: 'tax_return',
            sourceId: row.id,
            accountingDate: body.filedOn,
            documentDate: body.filedOn,
            documentNumber: body.filingReference,
            currency: 'NPR',
            fxRate: '1',
            fxSource: null,
            fxDate: null,
            components,
          });
        }
        await this.audit.record(tx, {
          action: 'tax.return.filed',
          entityType: TAX_RETURN_AUDIT_ENTITY,
          entityId: row.id,
          after: {
            status: 'filed',
            revision: row.revision,
            filedOn: body.filedOn,
            filingReference: body.filingReference,
            proofDocumentId: doc.id,
          },
        });
        return (await this.reader.toDtos(tx, scope, [updated], true))[0]!;
      },
    );
  }

  amend(id: string, body: AmendTaxReturnBody, idempotencyKey: string): Promise<TaxReturnDto> {
    return this.command('tax.return.amend', idempotencyKey, id, body, 201, async (tx, scope) => {
      const { row, all } = await this.lockRevisions(tx, scope, id);
      if (row.version !== body.expectedVersion) throw staleVersion();
      if (row.status !== 'filed') {
        throw invalidTransition('Only a filed return can be amended');
      }
      if (all.some((r) => r.revision > row.revision)) {
        throw invalidTransition('A later revision of this return already exists');
      }
      const [inserted] = await tx
        .insert(taxReturns)
        .values({
          ...scope,
          kind: row.kind,
          fiscalPeriodId: row.fiscalPeriodId,
          revision: row.revision + 1,
          status: 'draft',
          figures: ZERO_VAT_FIGURES,
        })
        .returning();
      if (inserted === undefined) throw new Error('tax return insert returned no row');
      await this.audit.record(tx, {
        action: 'tax.return.amended',
        entityType: TAX_RETURN_AUDIT_ENTITY,
        entityId: inserted.id,
        after: { revision: inserted.revision, amendsReturnId: row.id },
        meta: { reason: body.reason },
      });
      return (await this.reader.toDtos(tx, scope, [inserted], true))[0]!;
    });
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user' || principal.orgKind !== 'staff') return Promise.reject(forbidden());
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command,
          key,
          body: id === null ? body : { id, ...(body as Record<string, unknown>) },
        },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async lockRevisions(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<{ row: TaxReturnRow; all: TaxReturnRow[] }> {
    const [head] = await tx
      .select()
      .from(taxReturns)
      .where(scoped(scope).where(taxReturns, eq(taxReturns.id, id)));
    if (head === undefined) throw notFound();
    const all = await tx
      .select()
      .from(taxReturns)
      .where(
        scoped(scope).where(
          taxReturns,
          and(eq(taxReturns.kind, head.kind), eq(taxReturns.fiscalPeriodId, head.fiscalPeriodId)),
        ),
      )
      .orderBy(asc(taxReturns.revision))
      .for('update');
    const row = all.find((r) => r.id === id);
    if (row === undefined) throw notFound();
    return { row, all };
  }

  private async allClean(
    tx: DbTransaction,
    scope: TxScope,
    documentIds: readonly string[],
  ): Promise<boolean> {
    const live = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          scoped(scope).where(documents, inArray(documents.id, [...documentIds])),
          isNull(documents.removedAt),
        ),
      );
    if (live.length !== new Set(documentIds).size) return false;
    const versions = await tx
      .select({
        documentId: documentVersions.documentId,
        version: documentVersions.version,
        status: documentVersions.status,
      })
      .from(documentVersions)
      .where(
        scoped(scope).where(
          documentVersions,
          inArray(documentVersions.documentId, [...documentIds]),
        ),
      );
    const latest = new Map<string, { version: number; status: string }>();
    for (const v of versions) {
      if (v.status === 'rejected') continue;
      const seen = latest.get(v.documentId);
      if (seen === undefined || v.version > seen.version) latest.set(v.documentId, v);
    }
    return documentIds.every((id) => latest.get(id)?.status === 'clean');
  }
}
