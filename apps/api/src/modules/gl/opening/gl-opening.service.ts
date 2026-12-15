import type {
  CreateOpeningJournalBody,
  ManualJournalDetailDto,
  OpeningItemRow,
  OpeningItemImportDto,
  OpeningStatusDto,
} from '@bos/contracts';
import {
  OPENING_ITEM_CSV_COLUMNS,
  OPENING_ITEM_MAX_ROWS,
  OpeningItemRowSchema,
  dayBefore,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { Dec, moneyToString, parseMoney, toNpr } from '@bos/money-rules';
import {
  glAccounts,
  glAccountLinks,
  glBooks,
  manualJournals,
  openItems,
  openingItemImports,
  parties,
  scoped,
} from '@bos/db';
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { PartyImportFileError, parseCsv } from '../../party-imports/party-import.rules';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { GlBooksError } from '../books/gl-books.errors';
import { lockBooks } from '../engine/books-lock';
import {
  GlManualJournalsService,
  ManualJournalError,
} from '../manual-journals/gl-manual-journals.service';
import { GlOpeningCaller } from './gl-opening.caller';
import {
  checkOpeningRows,
  countOpeningRows,
  isExpired,
  openAtStart,
  openAtStartNpr,
  openingCarryKey,
  openingImportDto,
  openingRowKey,
} from './gl-opening.rules';

type OpenItemRow = typeof openItems.$inferSelect;

const importNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Import not found' });

export const GL_OPENING_ERROR_CODES = {
  opening_journal_exists: HttpStatus.CONFLICT,
  opening_import_has_errors: HttpStatus.CONFLICT,
  opening_import_expired: HttpStatus.CONFLICT,
  opening_inventory_account: HttpStatus.UNPROCESSABLE_ENTITY,
  opening_file_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlOpeningErrorCode = keyof typeof GL_OPENING_ERROR_CODES;

export class GlOpeningError extends HttpException {
  constructor(
    readonly code: GlOpeningErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_OPENING_ERROR_CODES[code]);
  }
}

export const GL_OPENING_CLOCK = Symbol('GL_OPENING_CLOCK');

@Injectable()
export class GlOpeningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlOpeningCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly journals: GlManualJournalsService,
    @Optional() @Inject(GL_OPENING_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  status(): Promise<OpeningStatusDto> {
    const { scope, actor } = this.caller.current();
    this.assertUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const books = await this.books(tx, scope);
        const journalId = await this.liveOpeningJournalId(tx, scope);
        let openingJournal: OpeningStatusDto['openingJournal'] = null;
        if (journalId !== null) {
          const detail = await this.journals.detail(tx, scope, journalId);
          const {
            lines: _lines,
            attachmentDocumentIds: _attachmentDocumentIds,
            totalDebitNpr: _totalDebitNpr,
            totalCreditNpr: _totalCreditNpr,
            ...summary
          } = detail;
          openingJournal = summary;
        }
        const [last] = await tx
          .select()
          .from(openingItemImports)
          .where(
            and(
              eq(openingItemImports.tenantId, scope.tenantId),
              eq(openingItemImports.organizationId, scope.organizationId),
            ),
          )
          .orderBy(desc(openingItemImports.createdAt), desc(openingItemImports.id))
          .limit(1);
        const totals =
          books.booksStartDate === null
            ? {
                receivablesNpr: '0.00',
                payablesNpr: '0.00',
                customerAdvancesNpr: '0.00',
                vendorAdvancesNpr: '0.00',
                controlDifferenceArNpr: '0.00',
                controlDifferenceApNpr: '0.00',
              }
            : await this.startTotals(tx, scope, books.booksStartDate);
        return {
          booksStartDate: books.booksStartDate,
          openingJournal,
          ...totals,
          lastImport: last ? openingImportDto(last) : null,
        };
      },
      READ_ONLY,
    );
  }

  async createJournal(
    body: CreateOpeningJournalBody,
    key: string,
  ): Promise<ManualJournalDetailDto> {
    const { scope, actor } = this.caller.current();
    this.assertUser(actor);
    const start = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const booksStartDate = await this.requireStart(tx, scope);
        const accountIds = [...new Set(body.lines.map((line) => line.glAccountId))];
        const accounts = await tx
          .select({ id: glAccounts.id, isControl: glAccounts.isControl })
          .from(glAccounts)
          .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, accountIds)));
        const accountById = new Map(accounts.map((account) => [account.id, account]));
        const inventory = await tx
          .select({ glAccountId: glAccountLinks.glAccountId })
          .from(glAccountLinks)
          .where(
            scoped(scope).where(
              glAccountLinks,
              and(
                eq(glAccountLinks.purpose, 'inventory'),
                inArray(glAccountLinks.glAccountId, accountIds),
              ),
            ),
          );
        const inventoryIds = new Set(inventory.map((row) => row.glAccountId));
        body.lines.forEach((line, index) => {
          const lineNumber = String(index + 1);
          if (inventoryIds.has(line.glAccountId)) {
            throw new GlOpeningError(
              'opening_inventory_account',
              `Line ${lineNumber}: stock accounts get their opening balance from the stock count`,
              { line: lineNumber },
            );
          }
          if (accountById.get(line.glAccountId)?.isControl) {
            throw new ManualJournalError(
              'manual_journal_control_account',
              `Line ${lineNumber}: receivables, payables and other control accounts get their opening balance from the import of open items`,
              { line: lineNumber },
            );
          }
        });
        return booksStartDate;
      },
      READ_ONLY,
    );

    try {
      return await this.journals.create(
        {
          kind: 'opening',
          accountingDate: dayBefore(start),
          memo: body.memo,
          lines: body.lines,
        },
        key,
      );
    } catch (error) {
      const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
      if (pg?.code !== '23505' || pg.constraint !== 'manual_journals_tenant_org_opening_unique')
        throw error;
      const manualJournalId = await withTx(
        this.db,
        scope,
        actor,
        (tx) => this.liveOpeningJournalId(tx, scope),
        READ_ONLY,
      );
      throw new GlOpeningError(
        'opening_journal_exists',
        'The opening balances were already entered',
        {
          ...(manualJournalId ? { manualJournalId } : {}),
        },
      );
    }
  }

  async preview(fileName: string, csv: string): Promise<OpeningItemImportDto> {
    const { scope, actor } = this.caller.current();
    this.assertUser(actor);
    let records: string[][];
    try {
      records = parseCsv(csv);
    } catch (error) {
      if (error instanceof PartyImportFileError)
        throw new GlOpeningError('opening_file_invalid', error.message);
      throw error;
    }
    const header = records[0]?.map((cell) => cell.trim().toLowerCase());
    if (!header || header.join('\0') !== OPENING_ITEM_CSV_COLUMNS.join('\0')) {
      throw new GlOpeningError(
        'opening_file_invalid',
        `The first row must be: ${OPENING_ITEM_CSV_COLUMNS.join(', ')}`,
      );
    }
    if (records.length - 1 > OPENING_ITEM_MAX_ROWS) {
      throw new GlOpeningError(
        'opening_file_invalid',
        `A file holds at most ${OPENING_ITEM_MAX_ROWS} rows`,
      );
    }

    return withTx(this.db, scope, actor, async (tx) => {
      const booksStartDate = await this.requireStart(tx, scope);
      const codes = [
        ...new Set(
          records
            .slice(1)
            .map((row) => row[1]?.trim() ?? '')
            .filter(Boolean),
        ),
      ];
      const partyRows =
        codes.length === 0
          ? []
          : await tx
              .select({ id: parties.id, code: parties.code, kind: parties.kind })
              .from(parties)
              .where(and(eq(parties.tenantId, scope.tenantId), inArray(parties.code, codes)));
      const partyByCode = new Map(
        partyRows
          .filter((party): party is typeof party & { code: string } => party.code !== null)
          .map((party) => [party.code, { id: party.id, kind: party.kind }]),
      );
      const rows = checkOpeningRows(records.slice(1), {
        booksStartDate,
        parties: partyByCode,
        committedKeys: await this.committedKeys(tx, scope),
        newId: randomUUID,
      });
      const counts = countOpeningRows(rows);
      const [batch] = await tx
        .insert(openingItemImports)
        .values({
          ...scope,
          status: 'previewed',
          fileName,
          ...counts,
          rows,
          createdBy: actor.id,
          createdAt: this.clock(),
        })
        .returning();
      if (!batch) throw new Error('opening import insert returned no row');
      await this.audit.record(tx, {
        action: 'gl.opening_items.previewed',
        entityType: 'opening_item_imports',
        entityId: batch.id,
        after: { fileName, ...counts },
      });
      return openingImportDto(batch);
    });
  }

  async getImport(id: string): Promise<OpeningItemImportDto> {
    const { scope, actor } = this.caller.current();
    this.assertUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [batch] = await tx
          .select()
          .from(openingItemImports)
          .where(scoped(scope).where(openingItemImports, eq(openingItemImports.id, id)))
          .limit(1);
        if (!batch) throw importNotFound();
        return openingImportDto(batch);
      },
      READ_ONLY,
    );
  }

  async commit(id: string): Promise<OpeningItemImportDto> {
    const { scope, actor } = this.caller.current();
    this.assertUser(actor);
    const now = this.clock();
    const outcome = await withTx(this.db, scope, actor, async (tx) => {
      const [batch] = await tx
        .select()
        .from(openingItemImports)
        .where(scoped(scope).where(openingItemImports, eq(openingItemImports.id, id)))
        .for('update')
        .limit(1);
      if (!batch) throw importNotFound();
      if (batch.status === 'committed')
        return { expired: false as const, dto: openingImportDto(batch) };
      if (batch.status === 'expired')
        throw new GlOpeningError(
          'opening_import_expired',
          'This preview has expired; upload the file again',
        );
      if (isExpired(batch.createdAt, now)) {
        await tx
          .update(openingItemImports)
          .set({ status: 'expired', rows: [] })
          .where(scoped(scope).where(openingItemImports, eq(openingItemImports.id, batch.id)));
        return { expired: true as const };
      }

      await lockBooks(tx, scope, 'share');
      const booksStartDate = await this.requireStart(tx, scope);
      if (kathmanduDateString(now) < booksStartDate) {
        throw new GlOpeningError(
          'opening_import_has_errors',
          `The books start on ${booksStartDate}. Commit the import on or after that day, so every payment made before it is counted`,
        );
      }
      if (batch.errorCount > 0)
        throw new GlOpeningError(
          'opening_import_has_errors',
          'Fix the rows with errors before you import',
        );

      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`gl-opening:${scope.tenantId}:${scope.organizationId}`}, 0))`,
      );
      const rows = OpeningItemRowSchema.array().parse(batch.rows);
      const keys = await this.committedKeys(tx, scope);
      if (rows.some((row) => keys.has(openingRowKey(row)) || row.documentDate >= booksStartDate)) {
        throw new GlOpeningError(
          'opening_import_has_errors',
          'The books start date or the imported items changed since the preview; upload the file again',
        );
      }

      const openingDate = dayBefore(booksStartDate);
      for (const row of rows) {
        if (
          row.status !== 'valid' ||
          row.partyId === null ||
          row.amountNpr === null ||
          row.fxRate === null
        ) {
          throw new GlOpeningError(
            'opening_import_has_errors',
            'The books start date or the imported items changed since the preview; upload the file again',
          );
        }
        const receivable = row.side === 'receivable';
        const sourceType = receivable ? 'opening_receivable' : 'opening_payable';
        const npr = row.currency === 'NPR';
        const { item } = await this.ledger.openItem(tx, scope, actor, {
          side: row.side,
          direction: receivable ? 'debit' : 'credit',
          partyId: row.partyId,
          sourceType,
          sourceId: row.itemId,
          currency: row.currency as 'NPR' | 'INR' | 'USD',
          amount: row.amount,
          amountNpr: row.amountNpr,
          fxRate: row.fxRate,
          fxSource: npr ? null : 'opening_import',
          fxDate: npr ? null : row.documentDate,
          documentDate: row.documentDate,
          dueDate: row.dueDate,
          accountingDate: openingDate,
        });
        await this.ledger.recordPosting(
          tx,
          scope,
          actor,
          {
            eventType: 'finance.opening_item.recorded',
            sourceType,
            sourceId: row.itemId,
            accountingDate: openingDate,
            documentDate: row.documentDate,
            documentNumber: row.documentNumber,
            currency: row.currency as 'NPR' | 'INR' | 'USD',
            fxRate: row.fxRate,
            ...(npr ? {} : { fxSource: 'opening_import', fxDate: row.documentDate }),
            party: { kind: receivable ? 'customer' : 'vendor', id: row.partyId },
            components: [
              {
                key: sourceType,
                amount: row.amount,
                amountNpr: row.amountNpr,
                dims: { openItemId: item.id },
              },
            ],
          },
          { opening: true },
        );
      }

      const carried = await this.carryExisting(tx, scope, actor, booksStartDate, openingDate);
      const [updated] = await tx
        .update(openingItemImports)
        .set({ status: 'committed', committedBy: actor.id, committedAt: now })
        .where(
          and(
            eq(openingItemImports.tenantId, scope.tenantId),
            eq(openingItemImports.organizationId, scope.organizationId),
            eq(openingItemImports.id, batch.id),
            eq(openingItemImports.status, 'previewed'),
          ),
        )
        .returning();
      if (!updated) throw new Error('opening import update returned no row');
      await this.audit.record(tx, {
        action: 'gl.opening_items.committed',
        entityType: 'opening_item_imports',
        entityId: batch.id,
        after: { fileName: batch.fileName, validCount: batch.validCount, carried },
      });
      return { expired: false as const, dto: openingImportDto(updated) };
    });
    if (outcome.expired)
      throw new GlOpeningError(
        'opening_import_expired',
        'This preview has expired; upload the file again',
      );
    return outcome.dto;
  }

  private async books(
    tx: DbTransaction,
    scope: TxScope,
  ): Promise<{ state: 'setup' | 'trial' | 'live'; booksStartDate: string | null }> {
    const [row] = await tx
      .select({ state: glBooks.state, booksStartDate: glBooks.booksStartDate })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      )
      .limit(1);
    return row ?? { state: 'setup', booksStartDate: null };
  }

  private async requireStart(tx: DbTransaction, scope: TxScope): Promise<string> {
    const books = await this.books(tx, scope);
    if (books.state === 'live')
      throw new GlBooksError('books_live', 'The books are open, so opening balances cannot change');
    if (books.booksStartDate === null)
      throw new GlBooksError('books_start_date_missing', 'Set the books start date first');
    return books.booksStartDate;
  }

  private async liveOpeningJournalId(tx: DbTransaction, scope: TxScope): Promise<string | null> {
    const [row] = await tx
      .select({ id: manualJournals.id })
      .from(manualJournals)
      .where(
        and(
          eq(manualJournals.tenantId, scope.tenantId),
          eq(manualJournals.organizationId, scope.organizationId),
          eq(manualJournals.kind, 'opening'),
          isNull(manualJournals.reversesManualJournalId),
          inArray(manualJournals.status, ['draft', 'pending_approval', 'posted']),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  private async committedKeys(tx: DbTransaction, scope: TxScope): Promise<Set<string>> {
    const batches = await tx
      .select({ rows: openingItemImports.rows })
      .from(openingItemImports)
      .where(
        and(
          eq(openingItemImports.tenantId, scope.tenantId),
          eq(openingItemImports.organizationId, scope.organizationId),
          eq(openingItemImports.status, 'committed'),
        ),
      );
    const keys = new Set<string>();
    for (const batch of batches) {
      for (const row of OpeningItemRowSchema.array().parse(batch.rows)) {
        if (row.status === 'valid') keys.add(openingRowKey(row));
      }
    }
    return keys;
  }

  private assertUser(actor: Actor): asserts actor is Extract<Actor, { kind: 'user' }> {
    if (actor.kind !== 'user')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
  }

  private carryExisting(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    booksStartDate: string,
    openingDate: string,
  ): Promise<number> {
    return this.carryExistingItems(tx, scope, actor, booksStartDate, openingDate);
  }

  private startTotals(
    tx: DbTransaction,
    scope: TxScope,
    booksStartDate: string,
  ): Promise<{
    receivablesNpr: string;
    payablesNpr: string;
    customerAdvancesNpr: string;
    vendorAdvancesNpr: string;
    controlDifferenceArNpr: string;
    controlDifferenceApNpr: string;
  }> {
    return this.calculateStartTotals(tx, scope, booksStartDate);
  }

  private preStartItems(
    tx: DbTransaction,
    scope: TxScope,
    booksStartDate: string,
  ): Promise<OpenItemRow[]> {
    return this.loadPreStartItems(tx, scope, booksStartDate);
  }

  private allocatedBeforeStart(
    tx: DbTransaction,
    scope: TxScope,
    items: readonly OpenItemRow[],
    booksStartDate: string,
  ): Promise<Map<string, string>> {
    return this.loadAllocationsBeforeStart(tx, scope, items, booksStartDate);
  }

  private async carryExistingItems(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    booksStartDate: string,
    openingDate: string,
  ): Promise<number> {
    const items = await this.preStartItems(tx, scope, booksStartDate);
    const allocatedBefore = await this.allocatedBeforeStart(tx, scope, items, booksStartDate);
    let carried = 0;
    for (const item of items) {
      if (item.sourceType === 'opening_receivable' || item.sourceType === 'opening_payable')
        continue;
      const open = openAtStart(item.amount, allocatedBefore.get(item.id) ?? '0.00');
      if (!open.gt(0)) continue;
      const receivable = item.side === 'receivable';
      const partyId = receivable ? item.customerPartyId : item.vendorPartyId;
      if (partyId === null) throw new Error(`open item ${item.id} has no party`);
      const sourceType = receivable ? 'opening_receivable' : 'opening_payable';
      const npr = item.currency === 'NPR';
      const result = await this.ledger.recordPosting(
        tx,
        scope,
        actor,
        {
          eventType: 'finance.opening_item.recorded',
          sourceType,
          sourceId: item.id,
          accountingDate: openingDate,
          documentDate: item.documentDate,
          currency: item.currency,
          fxRate: item.fxRate,
          ...(npr
            ? {}
            : { fxSource: item.fxSource ?? undefined, fxDate: item.fxDate ?? undefined }),
          party: { kind: receivable ? 'customer' : 'vendor', id: partyId },
          components: [
            {
              key: openingCarryKey(item.side, item.direction),
              amount: moneyToString(open),
              amountNpr: moneyToString(toNpr(open, item.currency, item.fxRate)),
              dims: { openItemId: item.id },
            },
          ],
        },
        { opening: true },
      );
      if (result.created) carried += 1;
    }
    return carried;
  }

  private async calculateStartTotals(
    tx: DbTransaction,
    scope: TxScope,
    booksStartDate: string,
  ): Promise<{
    receivablesNpr: string;
    payablesNpr: string;
    customerAdvancesNpr: string;
    vendorAdvancesNpr: string;
    controlDifferenceArNpr: string;
    controlDifferenceApNpr: string;
  }> {
    const items = await this.preStartItems(tx, scope, booksStartDate);
    const allocatedBefore = await this.allocatedBeforeStart(tx, scope, items, booksStartDate);
    let receivables = new Dec(0);
    let payables = new Dec(0);
    let customerAdvances = new Dec(0);
    let vendorAdvances = new Dec(0);
    for (const item of items) {
      const amountNpr = openAtStartNpr(item, allocatedBefore.get(item.id) ?? '0.00');
      if (!amountNpr.gt(0)) continue;
      if (item.side === 'receivable' && item.direction === 'debit')
        receivables = receivables.plus(amountNpr);
      else if (item.side === 'receivable') customerAdvances = customerAdvances.plus(amountNpr);
      else if (item.direction === 'credit') payables = payables.plus(amountNpr);
      else vendorAdvances = vendorAdvances.plus(amountNpr);
    }
    const carriedRows = await tx.execute<{ key: string; amount_npr: string }>(sql`
      SELECT pe.payload->'components'->0->>'key' AS key,
             COALESCE(SUM((pe.payload->'components'->0->>'amountNpr')::numeric), 0)::text AS amount_npr
        FROM app.posting_events pe
       WHERE pe.tenant_id = ${scope.tenantId}
         AND pe.organization_id = ${scope.organizationId}
         AND pe.event = 'finance.opening_item.recorded'
       GROUP BY pe.payload->'components'->0->>'key'
    `);
    const carried = new Map(carriedRows.rows.map((row) => [row.key, new Dec(row.amount_npr)]));
    const arDocument = carried.get('opening_receivable') ?? new Dec(0);
    const arAdvance = carried.get('opening_customer_advance') ?? new Dec(0);
    const apDocument = carried.get('opening_payable') ?? new Dec(0);
    const apAdvance = carried.get('opening_vendor_advance') ?? new Dec(0);
    return {
      receivablesNpr: moneyToString(receivables),
      payablesNpr: moneyToString(payables),
      customerAdvancesNpr: moneyToString(customerAdvances),
      vendorAdvancesNpr: moneyToString(vendorAdvances),
      controlDifferenceArNpr: moneyToString(
        receivables.minus(arDocument).plus(customerAdvances.minus(arAdvance)),
      ),
      controlDifferenceApNpr: moneyToString(
        payables.minus(apDocument).plus(vendorAdvances.minus(apAdvance)),
      ),
    };
  }

  private async loadPreStartItems(
    tx: DbTransaction,
    scope: TxScope,
    booksStartDate: string,
  ): Promise<OpenItemRow[]> {
    const itemDay = sql`COALESCE(
      (SELECT pe.accounting_date
         FROM app.posting_events pe
        WHERE pe.tenant_id = ${openItems.tenantId}
          AND pe.organization_id = ${openItems.organizationId}
          AND pe.source_type = ${openItems.sourceType}
          AND pe.source_id = ${openItems.sourceId}
        ORDER BY pe.created_at, pe.id
        LIMIT 1),
      ${openItems.documentDate}
    )`;
    return tx
      .select()
      .from(openItems)
      .where(
        and(
          eq(openItems.tenantId, scope.tenantId),
          eq(openItems.organizationId, scope.organizationId),
          lt(itemDay, sql`${booksStartDate}::date`),
        ),
      )
      .orderBy(asc(openItems.documentDate), asc(openItems.id));
  }

  private async loadAllocationsBeforeStart(
    tx: DbTransaction,
    scope: TxScope,
    items: readonly OpenItemRow[],
    booksStartDate: string,
  ): Promise<Map<string, string>> {
    if (items.length === 0) return new Map();
    const itemIds = sql.join(
      items.map((item) => sql`${item.id}::uuid`),
      sql`, `,
    );
    const rows = await tx.execute<{ item_id: string; amount: string }>(sql`
      SELECT oi.id AS item_id, COALESCE(SUM(a.amount), 0)::text AS amount
        FROM app.open_items oi
        JOIN app.open_item_allocations a
          ON (oi.direction = 'debit' AND a.debit_item_id = oi.id)
          OR (oi.direction = 'credit' AND a.credit_item_id = oi.id)
       WHERE oi.tenant_id = ${scope.tenantId}
         AND oi.organization_id = ${scope.organizationId}
         AND oi.id IN (${itemIds})
         AND COALESCE(
           (SELECT pe.accounting_date
              FROM app.posting_events pe
             WHERE pe.tenant_id = a.tenant_id
               AND pe.organization_id = a.organization_id
               AND pe.source_type = 'allocation'
               AND pe.source_id = a.id
             ORDER BY pe.created_at
             LIMIT 1),
           (a.created_at AT TIME ZONE 'Asia/Kathmandu')::date
         ) < ${booksStartDate}::date
       GROUP BY oi.id
    `);
    return new Map(rows.rows.map((row) => [row.item_id, moneyToString(parseMoney(row.amount))]));
  }
}
