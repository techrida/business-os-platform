// Stock adjustments service (P7 unit S32): drafts, evidence files, submit, approval effect and opening balances.
import type {
  CreateStockAdjustmentBody,
  DocumentVersionDto,
  LegacySerialView,
  LinkStockAdjustmentFileBody,
  ListLegacySerialsQuery,
  ListStockAdjustmentsQuery,
  StockAdjustmentLineBody,
  StockAdjustmentListItem,
  StockAdjustmentReasonCode,
  StockAdjustmentSource,
  StockAdjustmentVersionBody,
  StockAdjustmentView,
  StockOpeningCase,
  UpdateStockAdjustmentBody,
} from '@bos/contracts';
import {
  approvalRequests,
  catalogItems,
  documents,
  documentVersions,
  expenseAccounts,
  purchaseOrderLines,
  receiptLines,
  receipts,
  receiptSerials,
  salesUnits,
  scoped,
  stockAdjustmentLines,
  stockAdjustmentSerials,
  stockAdjustments,
  stockBatches,
  stockSerials,
  users,
  warehouseLocations,
  warehouses,
  workflowDefinitions,
  workflowVersions,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { allocateLargestRemainder, Dec, roundMoney } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, isNull, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import { can } from '../../../platform/authz/can';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency, updateVersioned } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { assertNotInfected, DocumentsService } from '../../../platform/documents/documents.service';
import { readTxContext } from '../../../platform/documents/tx-context';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { StockAdjustmentsCaller } from './stock-adjustments.caller';
import { buildAdjustmentPostingEvent, type PostingLineInput } from './stock-adjustment.posting';
import {
  AdjustmentLineError,
  needsManagement,
  STOCK_ADJUSTMENT_AUDIT_ENTITY,
  STOCK_ADJUSTMENT_OWNER_TYPE,
  STOCK_ADJUSTMENT_SERIES,
  validateLines,
  type RuleItem,
} from './stock-adjustment.rules';
import type { StockAdjustmentApprovalFacts } from './stock-adjustment.subject';

export const STOCK_ADJUSTMENT_CLOCK = Symbol('STOCK_ADJUSTMENT_CLOCK');
/** approval.blocked links may only open the inbox or memos (notify/templates.ts), so the notice opens the inbox. */
const BLOCKED_NOTICE_LINK = '/inbox/';

export interface StockAdjustmentFromSource {
  source: 'count' | 'return' | 'import' | 'activation';
  sourceId: string | null;
  reasonCode: StockAdjustmentReasonCode;
  warehouseId: string;
  note: string | null;
  occurredOn: string | null;
  evidenceDocumentIds: string[];
  sodUserIds: string[];
  lines: StockAdjustmentLineBody[];
  submit: boolean;
}

export type StockAdjustmentDecidedHandler = (
  tx: DbTransaction,
  scope: TxScope,
  adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
) => Promise<void>;

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Adjustment not found' });
const conflict = (message: string) =>
  new ConflictException({
    code: 'conflict',
    message,
  });
const invalidTransition = () =>
  new ConflictException({
    code: 'invalid_transition',
    message: 'Only a draft adjustment can be changed.',
  });
const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });

/** What the admins are told when a step has nobody who may decide it. */
interface BlockedNotice {
  requestId: string;
  reference: string;
  rowVersion: number;
  reason: string;
}

/** Thrown inside the submit transaction so it rolls back (idempotency claim included); never leaves the service. */
class NoEligibleApprover extends Error {
  constructor(readonly notice: BlockedNotice) {
    super('no eligible approver');
  }
}

interface AdjustmentRow {
  id: string;
  tenantId: string;
  organizationId: string;
  reasonCode: StockAdjustmentReasonCode;
  source: StockAdjustmentSource;
  sourceId: string | null;
  warehouseId: string;
  note: string | null;
  requestedBy: string;
  approvalRequestId: string | null;
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'discarded';
  totalValueNpr: string;
  occurredOn: string | null;
  number: string | null;
  version: number;
}

interface StoredLine {
  id: string;
  lineNo: number;
  itemId: string;
  locationId: string | null;
  batchId: string | null;
  quantityDelta: string;
  unitValueNpr: string | null;
  valueNpr: string;
  openingCase: StockOpeningCase | null;
  expenseAccountId: string | null;
}

/** `q` for ILIKE: `%`, `_` and `\` match themselves. */
const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

@Injectable()
export class StockAdjustmentsService {
  private readonly decidedHandlers = new Map<
    StockAdjustmentSource,
    StockAdjustmentDecidedHandler
  >();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockAdjustmentsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    private readonly notify: NotifyService,
    private readonly ledger: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    private readonly events: EventsService,
    @Optional()
    @Inject(STOCK_ADJUSTMENT_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------------------------------------- reads

  async list(
    query: ListStockAdjustmentsQuery,
  ): Promise<{ rows: StockAdjustmentListItem[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where: SQL[] = [
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
        ];
        if (query.status?.length) where.push(inArray(stockAdjustments.status, query.status));
        if (query.reasonCode?.length)
          where.push(inArray(stockAdjustments.reasonCode, query.reasonCode));
        if (query.source?.length) where.push(inArray(stockAdjustments.source, query.source));
        if (query.warehouseId?.length)
          where.push(inArray(stockAdjustments.warehouseId, query.warehouseId));
        if (query.q !== undefined) where.push(ilike(stockAdjustments.number, likePattern(query.q)));
        const filter = and(...where);

        const rows = await tx
          .select({
            id: stockAdjustments.id,
            number: stockAdjustments.number,
            reasonCode: stockAdjustments.reasonCode,
            source: stockAdjustments.source,
            warehouseCode: warehouses.code,
            status: stockAdjustments.status,
            displayName: users.displayName,
            email: users.email,
            occurredOn: stockAdjustments.occurredOn,
            totalValueNpr: stockAdjustments.totalValueNpr,
          })
          .from(stockAdjustments)
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, stockAdjustments.tenantId),
              eq(warehouses.organizationId, stockAdjustments.organizationId),
              eq(warehouses.id, stockAdjustments.warehouseId),
            ),
          )
          .innerJoin(
            users,
            and(
              eq(users.tenantId, stockAdjustments.tenantId),
              eq(users.id, stockAdjustments.requestedBy),
            ),
          )
          .where(scoped(scope).where(stockAdjustments, filter))
          .orderBy(desc(stockAdjustments.createdAt), desc(stockAdjustments.id))
          .limit(query.limit)
          .offset(query.offset);

        const [{ value: total } = { value: 0 }] = await tx
          .select({ value: count() })
          .from(stockAdjustments)
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, stockAdjustments.tenantId),
              eq(warehouses.organizationId, stockAdjustments.organizationId),
              eq(warehouses.id, stockAdjustments.warehouseId),
            ),
          )
          .innerJoin(
            users,
            and(
              eq(users.tenantId, stockAdjustments.tenantId),
              eq(users.id, stockAdjustments.requestedBy),
            ),
          )
          .where(scoped(scope).where(stockAdjustments, filter));

        const ids = rows.map((r) => r.id);
        const counts = new Map<string, number>();
        if (ids.length > 0) {
          const grouped = await tx
            .select({
              id: stockAdjustmentLines.stockAdjustmentId,
              value: count(),
            })
            .from(stockAdjustmentLines)
            .where(
              and(
                eq(stockAdjustmentLines.tenantId, scope.tenantId),
                eq(stockAdjustmentLines.organizationId, scope.organizationId),
                inArray(stockAdjustmentLines.stockAdjustmentId, ids),
              ),
            )
            .groupBy(stockAdjustmentLines.stockAdjustmentId);
          for (const g of grouped) counts.set(g.id, g.value);
        }

        const showValue = can(principal, 'inventory.cost.read').allowed;
        return {
          rows: rows.map((r) => ({
            id: r.id,
            number: r.number,
            reasonCode: r.reasonCode,
            source: r.source,
            warehouseCode: r.warehouseCode,
            status: r.status,
            requestedByName: r.displayName ?? r.email ?? 'Unknown user',
            occurredOn: r.occurredOn,
            ...(showValue ? { totalValueNpr: r.totalValueNpr } : {}),
            lineCount: counts.get(r.id) ?? 0,
          })),
          total,
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<StockAdjustmentView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.toView(tx, scope, id, principal), READ_ONLY);
  }

  async listLegacySerials(
    query: ListLegacySerialsQuery,
  ): Promise<{ rows: LegacySerialView[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where: SQL[] = [
          eq(receiptSerials.tenantId, scope.tenantId),
          eq(receiptSerials.organizationId, scope.organizationId),
          eq(receiptLines.tenantId, scope.tenantId),
          eq(receiptLines.organizationId, scope.organizationId),
          eq(receiptLines.id, receiptSerials.receiptLineId),
          eq(receipts.tenantId, scope.tenantId),
          eq(receipts.organizationId, scope.organizationId),
          eq(receipts.id, receiptLines.receiptId),
          eq(purchaseOrderLines.tenantId, scope.tenantId),
          eq(purchaseOrderLines.organizationId, scope.organizationId),
          eq(purchaseOrderLines.id, receiptLines.poLineId),
          inArray(receipts.status, ['confirmed', 'reversed']),
          sql`${receiptLines.quantity} > 0`,
        ];
        if (query.q !== undefined) where.push(ilike(receiptSerials.serialNo, likePattern(query.q)));
        const filter = and(...where);

        const duplicate = sql<boolean>`count(*) over (partition by lower(${receiptSerials.serialNo})) > 1`;
        const inRegister = sql<boolean>`exists (
          select 1 from app.stock_serials s
          where s.tenant_id = ${receiptSerials.tenantId}
            and s.organization_id = ${receiptSerials.organizationId}
            and lower(s.serial_no) = lower(${receiptSerials.serialNo})
        )`;

        const rows = await tx
          .select({
            serialNo: receiptSerials.serialNo,
            receiptNumber: receipts.number,
            receivedAt: receipts.receivedAt,
            description: purchaseOrderLines.description,
            duplicate,
            inRegister,
          })
          .from(receiptSerials)
          .innerJoin(receiptLines, eq(receiptLines.id, receiptSerials.receiptLineId))
          .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
          .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, receiptLines.poLineId))
          .where(scoped(scope).where(receiptSerials, filter))
          .orderBy(asc(sql`lower(${receiptSerials.serialNo})`), asc(receipts.receivedAt))
          .limit(query.limit)
          .offset(query.offset);

        const [{ value: total } = { value: 0 }] = await tx
          .select({ value: count() })
          .from(receiptSerials)
          .innerJoin(receiptLines, eq(receiptLines.id, receiptSerials.receiptLineId))
          .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
          .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, receiptLines.poLineId))
          .where(scoped(scope).where(receiptSerials, filter));

        return {
          rows: rows.map((r) => ({
            serialNo: r.serialNo,
            receiptNumber: r.receiptNumber,
            receivedAt: r.receivedAt,
            description: r.description,
            duplicate: r.duplicate,
            inRegister: r.inRegister,
          })),
          total,
        };
      },
      READ_ONLY,
    );
  }

  // -------------------------------------------------------------------------------------------- writes

  async create(
    body: CreateStockAdjustmentBody,
    idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return this.command(
      'inventory.adjustment.create',
      idempotencyKey,
      null,
      body,
      201,
      async (tx) => this.createInTx(tx, scope, actor, principal, body, now),
    );
  }

  async update(
    id: string,
    body: UpdateStockAdjustmentBody,
    idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    const { scope, principal } = this.caller.current();
    const now = this.clock();
    return this.command(
      'inventory.adjustment.update',
      idempotencyKey,
      id,
      body,
      200,
      async (tx) => {
        const row = await this.lockDraft(tx, scope, id, body.expectedVersion);
        const reasonCode = body.reasonCode ?? row.reasonCode;
        const warehouseId = body.warehouseId ?? row.warehouseId;
        const columns: Partial<typeof stockAdjustments.$inferInsert> = { updatedAt: now };
        if (body.reasonCode !== undefined) columns.reasonCode = body.reasonCode;
        if (body.warehouseId !== undefined) columns.warehouseId = body.warehouseId;
        if (body.note !== undefined) columns.note = body.note;
        if (body.occurredOn !== undefined) columns.occurredOn = body.occurredOn;
        if (
          body.lines !== undefined ||
          body.reasonCode !== undefined ||
          body.warehouseId !== undefined
        ) {
          const lines = body.lines ?? (await this.storedLinesAsBody(tx, scope, id));
          columns.totalValueNpr = await this.writeLines(
            tx,
            scope,
            id,
            { reasonCode, warehouseId, source: row.source },
            lines,
          );
        }
        await updateVersioned(tx, stockAdjustments, id, row.version, columns);
        return this.toView(tx, scope, id, principal);
      },
    );
  }

  async linkFile(
    id: string,
    body: LinkStockAdjustmentFileBody,
    idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    const { scope, principal } = this.caller.current();
    return this.command(
      'inventory.adjustment.file.link',
      idempotencyKey,
      id,
      body,
      200,
      async (tx) => {
        await this.lockDraft(tx, scope, id, undefined);
        const doc = await this.documents.getOwnedBy(
          scope,
          { ownerType: STOCK_ADJUSTMENT_OWNER_TYPE, ownerId: id },
          body.documentId,
        );
        if (doc === null) {
          throw new NotFoundException({
            code: 'not_found',
            message: 'File not found on this adjustment',
          });
        }
        await assertNotInfected(tx, scope, [body.documentId]);
        return this.toView(tx, scope, id, principal);
      },
    );
  }

  async removeFile(id: string, documentId: string, idempotencyKey: string): Promise<void> {
    const { scope } = this.caller.current();
    await this.command(
      'inventory.adjustment.file.remove',
      idempotencyKey,
      id,
      { documentId },
      204,
      async (tx) => {
        await this.lockDraft(tx, scope, id, undefined);
        const doc = await this.documents.getOwnedBy(
          scope,
          { ownerType: STOCK_ADJUSTMENT_OWNER_TYPE, ownerId: id },
          documentId,
        );
        if (doc === null) {
          throw new NotFoundException({
            code: 'not_found',
            message: 'File not found on this adjustment',
          });
        }
        await this.documents.removeInTransaction(tx, scope, documentId);
      },
    );
  }

  async submit(
    id: string,
    body: StockAdjustmentVersionBody,
    idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    try {
      return await this.command(
        'inventory.adjustment.submit',
        idempotencyKey,
        id,
        body,
        200,
        async (tx) => {
          await this.submitInTx(tx, scope, actor, id, body.expectedVersion, now);
          return this.toView(tx, scope, id, principal);
        },
      );
    } catch (error) {
      if (!(error instanceof NoEligibleApprover)) throw error;
      // The submit transaction rolled back; the notice gets a transaction of its own so it is kept.
      await withTx(this.db, scope, actor, (tx) =>
        this.notifyBlocked(tx, scope.tenantId, error.notice),
      );
      throw unprocessable(
        'NO_ELIGIBLE_APPROVER',
        `This stock adjustment cannot be submitted: ${error.notice.reason}. An administrator has been told.`,
      );
    }
  }

  async discard(
    id: string,
    body: StockAdjustmentVersionBody,
    idempotencyKey: string,
  ): Promise<StockAdjustmentView> {
    const { scope, principal } = this.caller.current();
    const now = this.clock();
    return this.command(
      'inventory.adjustment.discard',
      idempotencyKey,
      id,
      body,
      200,
      async (tx) => {
        const row = await this.lockDraft(tx, scope, id, body.expectedVersion);
        await updateVersioned(tx, stockAdjustments, id, row.version, {
          status: 'discarded',
          discardedAt: now,
          updatedAt: now,
        });
        await this.audit.record(tx, {
          action: 'inventory.adjustment.discarded',
          entityType: STOCK_ADJUSTMENT_AUDIT_ENTITY,
          entityId: id,
          before: { status: row.status },
          after: { status: 'discarded' },
        });
        // R-37: a discarded draft ends like a rejected one for its source.
        await this.decidedHandlers.get(row.source)?.(tx, scope, {
          id,
          sourceId: row.sourceId,
          status: 'rejected',
        });
        return this.toView(tx, scope, id, principal);
      },
    );
  }

  // -------------------------------------------------------------------------------------- from a source

  async createFromSource(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockAdjustmentFromSource,
  ): Promise<{ id: string }> {
    if (actor.kind !== 'user') {
      throw new Error('stock adjustment: createFromSource needs a user actor');
    }
    if (input.source === 'activation' ? input.sourceId !== null : input.sourceId === null) {
      throw new Error(`stock adjustment: source ${input.source} needs the right sourceId`);
    }
    const now = this.clock();
    const [row] = await tx
      .insert(stockAdjustments)
      .values({
        ...scope,
        reasonCode: input.reasonCode,
        source: input.source,
        sourceId: input.sourceId,
        warehouseId: input.warehouseId,
        note: input.note,
        occurredOn: input.occurredOn,
        requestedBy: actor.id,
      })
      .returning({ id: stockAdjustments.id });
    if (row === undefined) throw new Error('stock adjustment: the insert returned no row');
    const total = await this.writeLines(
      tx,
      scope,
      row.id,
      {
        reasonCode: input.reasonCode,
        warehouseId: input.warehouseId,
        source: input.source,
      },
      input.lines,
    );
    await tx
      .update(stockAdjustments)
      .set({ totalValueNpr: total, updatedAt: now })
      .where(
        and(
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
          eq(stockAdjustments.id, row.id),
        ),
      );
    if (input.submit) {
      await this.submitInTx(tx, scope, actor, row.id, undefined, now, {
        evidenceDocumentIds: input.evidenceDocumentIds,
        sodExtra: input.sodUserIds,
        fromSource: true,
      });
    }
    return { id: row.id };
  }

  registerDecidedHandler(
    source: StockAdjustmentSource,
    handler: StockAdjustmentDecidedHandler,
  ): void {
    if (this.decidedHandlers.has(source)) {
      throw new Error(`stock adjustment: a decided handler for ${source} is already registered`);
    }
    this.decidedHandlers.set(source, handler);
  }

  // -------------------------------------------------------------------------------------------- decide

  /** Runs inside the approval engine's deciding transaction. */
  async decide(
    tx: DbTransaction,
    id: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const scope: TxScope = {
      tenantId: ctx.scope.tenantId,
      organizationId: ctx.scope.organizationId,
    };
    const actor: Actor = {
      kind: ctx.actorKind as Actor['kind'],
      id: ctx.actorId,
      correlationId: `stock_adjustment:${id}`,
    };
    const now = this.clock();
    const [row] = await tx
      .select()
      .from(stockAdjustments)
      .where(
        and(
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
          eq(stockAdjustments.id, id),
        ),
      )
      .for('update');
    // A replay of a decision that already ran changes nothing.
    if (row === undefined || row.status !== 'pending_approval') return;

    if (outcome === 'returned') {
      await updateVersioned(tx, stockAdjustments, id, row.version, {
        status: 'draft',
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'inventory.adjustment.returned',
        entityType: STOCK_ADJUSTMENT_AUDIT_ENTITY,
        entityId: id,
        before: { status: row.status },
        after: { status: 'draft' },
      });
      return;
    }

    if (outcome === 'rejected') {
      await updateVersioned(tx, stockAdjustments, id, row.version, {
        status: 'rejected',
        decidedAt: now,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'inventory.adjustment.rejected',
        entityType: STOCK_ADJUSTMENT_AUDIT_ENTITY,
        entityId: id,
        before: { status: row.status },
        after: { status: 'rejected' },
      });
      await this.decidedHandlers.get(row.source)?.(tx, scope, {
        id,
        sourceId: row.sourceId,
        status: 'rejected',
      });
      return;
    }

    await this.approve(tx, scope, actor, row, now);
  }

  private async approve(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    row: AdjustmentRow,
    now: Date,
  ): Promise<void> {
    const occurredOn = row.occurredOn ?? kathmanduDateString(now);
    const lines = await tx
      .select({
        id: stockAdjustmentLines.id,
        lineNo: stockAdjustmentLines.lineNo,
        itemId: stockAdjustmentLines.itemId,
        locationId: stockAdjustmentLines.locationId,
        batchId: stockAdjustmentLines.batchId,
        quantityDelta: stockAdjustmentLines.quantityDelta,
        unitValueNpr: stockAdjustmentLines.unitValueNpr,
        valueNpr: stockAdjustmentLines.valueNpr,
        openingCase: stockAdjustmentLines.openingCase,
        expenseAccountId: stockAdjustmentLines.expenseAccountId,
        categoryId: catalogItems.categoryId,
        tracking: catalogItems.tracking,
      })
      .from(stockAdjustmentLines)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, stockAdjustmentLines.tenantId),
          eq(catalogItems.id, stockAdjustmentLines.itemId),
        ),
      )
      .where(
        and(
          eq(stockAdjustmentLines.tenantId, scope.tenantId),
          eq(stockAdjustmentLines.organizationId, scope.organizationId),
          eq(stockAdjustmentLines.stockAdjustmentId, row.id),
        ),
      )
      .orderBy(asc(stockAdjustmentLines.lineNo));

    const serialsByLine = await this.serialRowsOf(
      tx,
      scope,
      lines.map((l) => l.id),
    );
    const doc = { sourceType: 'stock_adjustment' as const, sourceId: row.id, occurredOn };

    const valuesAfter = new Map<string, string>(lines.map((l) => [l.id, l.valueNpr]));

    const decreases = lines.filter((l) => new Dec(l.quantityDelta).lessThan(0));
    if (decreases.length > 0) {
      const posted = await this.ledger.postOut(
        tx,
        scope,
        actor,
        doc,
        decreases.map((l) => {
          const serials = serialsByLine.get(l.id) ?? [];
          return {
            sourceLineId: l.id,
            movementType: 'adjustment_out' as const,
            itemId: l.itemId,
            place: {
              warehouseId: row.warehouseId,
              locationId: l.locationId as string,
              batchId: l.batchId,
            },
            quantity: new Dec(l.quantityDelta).abs().toFixed(4),
            ...(l.tracking === 'serial'
              ? { serialIds: serials.flatMap((s) => (s.serialId === null ? [] : [s.serialId])) }
              : {}),
          };
        }),
      );
      for (const movement of posted) {
        valuesAfter.set(movement.sourceLineId, movement.valueNpr);
        await tx
          .update(stockAdjustmentLines)
          .set({ valueNpr: movement.valueNpr })
          .where(
            and(
              eq(stockAdjustmentLines.tenantId, scope.tenantId),
              eq(stockAdjustmentLines.organizationId, scope.organizationId),
              eq(stockAdjustmentLines.id, movement.sourceLineId),
            ),
          );
      }
    }

    const increases = lines.filter((l) => new Dec(l.quantityDelta).greaterThan(0));
    if (increases.length > 0) {
      const posted = await this.ledger.postIn(
        tx,
        scope,
        actor,
        doc,
        increases.map((l) => {
          const serials = serialsByLine.get(l.id) ?? [];
          return {
            sourceLineId: l.id,
            movementType: 'adjustment_in' as const,
            itemId: l.itemId,
            place: {
              warehouseId: row.warehouseId,
              locationId: l.locationId as string,
              batchId: l.batchId,
            },
            quantity: new Dec(l.quantityDelta).toFixed(4),
            valueNpr: l.valueNpr,
            ...(l.tracking === 'serial'
              ? {
                  newSerials: serials.map((s) => ({
                    serialNo: s.serialNo,
                    costNpr: l.unitValueNpr ?? '0',
                  })),
                }
              : {}),
          };
        }),
      );
      for (const movement of posted) {
        valuesAfter.set(movement.sourceLineId, movement.valueNpr);
        const named = serialsByLine.get(movement.sourceLineId) ?? [];
        if (named.length === 0) continue;
        const byNo = new Map(movement.serials.map((s) => [s.serialNo.toLowerCase(), s.serialId]));
        for (const serial of named) {
          const serialId = byNo.get(serial.serialNo.toLowerCase());
          if (serialId === undefined) continue;
          await tx
            .update(stockAdjustmentSerials)
            .set({ serialId })
            .where(
              and(
                eq(stockAdjustmentSerials.tenantId, scope.tenantId),
                eq(stockAdjustmentSerials.organizationId, scope.organizationId),
                eq(stockAdjustmentSerials.id, serial.id),
              ),
            );
        }
      }
    }

    // Landed cost adds value to the units already in stock; it moves no quantity.
    const landed = lines.filter(
      (l) => row.reasonCode === 'landed_cost' && new Dec(l.quantityDelta).isZero(),
    );
    if (landed.length > 0) {
      await this.ledger.revalue(
        tx,
        scope,
        actor,
        doc,
        await Promise.all(
          landed.map(async (l) => {
            const units =
              l.tracking === 'serial'
                ? await tx
                    .select({ id: stockSerials.id })
                    .from(stockSerials)
                    .where(
                      and(
                        eq(stockSerials.tenantId, scope.tenantId),
                        eq(stockSerials.organizationId, scope.organizationId),
                        eq(stockSerials.itemId, l.itemId),
                        inArray(stockSerials.status, ['in_stock', 'reserved', 'quarantine']),
                      ),
                    )
                    .orderBy(asc(stockSerials.id))
                : [];
            if (l.tracking === 'serial' && units.length === 0) {
              throw unprocessable(
                'bad_request',
                `Line ${l.lineNo}: no unit of this item is in stock to carry the landed cost.`,
              );
            }
            const serial = l.tracking === 'serial';
            const shares = serial
              ? allocateLargestRemainder(
                  new Dec(l.valueNpr).abs(),
                  units.map(() => new Dec(1)),
                )
              : [];
            return {
              sourceLineId: l.id,
              itemId: l.itemId,
              deltaNpr: new Dec(l.valueNpr).abs().toFixed(2),
              ...(serial
                ? {
                    serialDeltas: units.map((u, i) => ({
                      serialId: u.id,
                      deltaNpr: (shares[i] ?? new Dec(0)).toFixed(2),
                    })),
                  }
                : {}),
            };
          }),
        ),
      );
    }

    const total = [...valuesAfter.values()]
      .reduce((sum, v) => sum.plus(new Dec(v).abs()), new Dec(0))
      .toFixed(2);
    await updateVersioned(tx, stockAdjustments, row.id, row.version, {
      status: 'approved',
      decidedAt: now,
      totalValueNpr: total,
      updatedAt: now,
    });

    const postingLines: PostingLineInput[] = lines.map((l) => {
      if (l.categoryId === null) {
        throw new Error(`stock adjustment ${row.id}: line ${l.lineNo} has no category to post to`);
      }
      return {
        reasonCode: row.reasonCode,
        quantityDelta: l.quantityDelta,
        openingCase: l.openingCase,
        valueNpr: new Dec(valuesAfter.get(l.id) ?? l.valueNpr).abs().toFixed(2),
        categoryId: l.categoryId,
        expenseAccountId: l.expenseAccountId,
      };
    });
    const event = buildAdjustmentPostingEvent({
      adjustmentId: row.id,
      number: row.number ?? '',
      occurredOn,
      lines: postingLines,
    });
    if (event !== null) await this.posting.post(tx, scope, actor, event);

    await this.events.publish(tx, {
      type: 'stock.adjusted',
      entityId: row.id,
      payload: {
        adjustmentId: row.id,
        number: row.number,
        reasonCode: row.reasonCode,
        warehouseId: row.warehouseId,
        lines: lines.map((l) => ({ itemId: l.itemId, quantityDelta: l.quantityDelta })),
      },
    });

    await this.decidedHandlers.get(row.source)?.(tx, scope, {
      id: row.id,
      sourceId: row.sourceId,
      status: 'approved',
    });

    await this.audit.record(tx, {
      action: 'inventory.adjustment.approved',
      entityType: STOCK_ADJUSTMENT_AUDIT_ENTITY,
      entityId: row.id,
      before: { status: row.status },
      after: { status: 'approved', totalValueNpr: total },
    });
  }

  // -------------------------------------------------------------------------------------------- submit

  private async submitInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    id: string,
    expectedVersion: number | undefined,
    now: Date,
    extras?: { evidenceDocumentIds?: string[]; sodExtra?: string[]; fromSource?: boolean },
  ): Promise<void> {
    const row = await this.lockDraft(tx, scope, id, expectedVersion);
    // Decrease values are re-estimated from today's pool; the total is the sum of the final line values.
    const lines = await this.storedLinesAsBody(tx, scope, id);
    const total = await this.writeLines(
      tx,
      scope,
      id,
      { reasonCode: row.reasonCode, warehouseId: row.warehouseId, source: row.source },
      lines,
    );
    const today = kathmanduDateString(now);
    const occurredOn = row.occurredOn ?? today;
    if (occurredOn > today) {
      throw unprocessable('stock_date_in_future', 'The adjustment date cannot be in the future.');
    }

    const ownFiles = await this.documents.listForOwner(scope, STOCK_ADJUSTMENT_OWNER_TYPE, id, tx);
    const given = extras?.evidenceDocumentIds ?? [];
    if (given.length > 0) await this.assertLiveDocuments(tx, scope, given);
    const documentIds = [...new Set([...ownFiles.map((v) => v.documentId), ...given])];
    await assertNotInfected(tx, scope, documentIds);
    if (documentIds.length === 0) {
      throw unprocessable('evidence_required', 'Add at least one file before you submit.');
    }
    if (!(await this.documents.allClean(scope, STOCK_ADJUSTMENT_OWNER_TYPE, id, tx))) {
      throw unprocessable(
        'evidence_required',
        'Wait until every file has been checked, then submit.',
      );
    }
    if (given.length > 0) {
      const versions = await this.versionsOf(tx, scope, given);
      for (const id_ of given) {
        const newest = newestNonRejectedStatus(versions.filter((v) => v.documentId === id_));
        if (newest !== 'clean') {
          throw unprocessable(
            'evidence_required',
            'Wait until every file has been checked, then submit.',
          );
        }
      }
    }

    const [published] = await tx
      .select({ id: workflowVersions.id })
      .from(workflowDefinitions)
      .innerJoin(workflowVersions, eq(workflowVersions.id, workflowDefinitions.currentVersionId))
      .where(
        and(
          eq(workflowDefinitions.tenantId, scope.tenantId),
          eq(workflowDefinitions.organizationId, scope.organizationId),
          eq(workflowDefinitions.documentType, 'stock_adjustment'),
          eq(workflowVersions.status, 'published'),
        ),
      )
      .limit(1);
    if (published === undefined) {
      throw new ConflictException({
        code: 'approval_workflow_missing',
        message:
          'Stock adjustments cannot be submitted yet: the stock adjustment workflow is not set up for this company. Ask an administrator to publish it.',
      });
    }

    const limit = await this.settings.get(scope, 'inventory.adjustment.management_npr');
    const facts: StockAdjustmentApprovalFacts = {
      totalValueNpr: total,
      needsManagement: needsManagement(total, limit),
      reasonCode: row.reasonCode,
      source: row.source,
    };
    const sodUserIds = [...new Set([row.requestedBy, actor.id, ...(extras?.sodExtra ?? [])])];
    const draftReference = row.number ?? `Draft stock adjustment ${id.slice(0, 8)}`;
    const blocked = (reason: string) =>
      new NoEligibleApprover({
        requestId: id,
        reference: draftReference,
        rowVersion: row.version,
        reason,
      });

    // First, before any write: a route with a blocked step is refused instead of opening a stuck request.
    const plan = await this.approvals.preview(scope, 'stock_adjustment', facts, sodUserIds);
    if (plan.blocked) throw blocked(plan.blockReason ?? 'No eligible approver');

    const issued =
      row.number === null ? await this.numbering.issue(tx, STOCK_ADJUSTMENT_SERIES, now) : null;
    const number = row.number ?? issued?.number ?? '';

    const snapshotLines = await this.snapshotLines(tx, scope, id);
    const snapshot = {
      number,
      reasonCode: row.reasonCode,
      source: row.source,
      warehouseCode: await this.warehouseCode(tx, scope, row.warehouseId),
      occurredOn,
      note: row.note,
      totalValueNpr: total,
      needsManagement: facts.needsManagement,
      lines: snapshotLines,
      ...(extras?.evidenceDocumentIds === undefined
        ? {}
        : { evidenceDocumentIds: extras.evidenceDocumentIds }),
    };

    const request = await this.approvals.submit(tx, {
      documentType: 'stock_adjustment',
      documentId: id,
      documentNumber: number,
      title: `Stock adjustment ${number}`,
      snapshot,
      facts,
      requesterUserId: row.requestedBy,
      submittedByUserId: actor.id,
      sodUserIds,
    });
    if (request.status === 'blocked') {
      // The engine re-planned inside the transaction: an approver lost since the preview.
      throw blocked('No eligible approver');
    }

    const columns: Partial<typeof stockAdjustments.$inferInsert> = {
      status: 'pending_approval',
      approvalRequestId: request.requestId,
      occurredOn,
      submittedAt: now,
      totalValueNpr: total,
      updatedAt: now,
    };
    if (issued !== null) {
      columns.number = issued.number;
      columns.numberSeq = issued.seq;
      columns.fiscalYear = issued.fiscalYear;
    }
    await updateVersioned(tx, stockAdjustments, id, row.version, columns);
    await this.audit.record(tx, {
      action: 'inventory.adjustment.submitted',
      entityType: STOCK_ADJUSTMENT_AUDIT_ENTITY,
      entityId: id,
      before: { status: row.status },
      after: {
        status: 'pending_approval',
        number,
        totalValueNpr: total,
        needsManagement: facts.needsManagement,
      },
    });
  }

  // ------------------------------------------------------------------------------------------- helpers

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async (inner) => ({ status, response: await work(inner) }),
      );
      return done.response;
    });
  }

  private async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    principal: Principal,
    body: CreateStockAdjustmentBody,
    now: Date,
  ): Promise<StockAdjustmentView> {
    const [warehouse] = await tx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          eq(warehouses.id, body.warehouseId),
        ),
      );
    if (warehouse === undefined) throw badRequest('Choose a warehouse of this company.');
    const [row] = await tx
      .insert(stockAdjustments)
      .values({
        ...scope,
        reasonCode: body.reasonCode,
        source: 'manual',
        sourceId: null,
        warehouseId: body.warehouseId,
        note: body.note ?? null,
        requestedBy: actor.id,
        occurredOn: body.occurredOn ?? null,
      })
      .returning({ id: stockAdjustments.id });
    if (row === undefined) throw new Error('stock adjustment: the insert returned no row');
    const total = await this.writeLines(
      tx,
      scope,
      row.id,
      { reasonCode: body.reasonCode, warehouseId: body.warehouseId, source: 'manual' },
      body.lines,
    );
    await tx
      .update(stockAdjustments)
      .set({ totalValueNpr: total, updatedAt: now })
      .where(
        and(
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
          eq(stockAdjustments.id, row.id),
        ),
      );
    return this.toView(tx, scope, row.id, principal);
  }

  private async lockDraft(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion: number | undefined,
  ): Promise<AdjustmentRow> {
    const [row] = await tx
      .select()
      .from(stockAdjustments)
      .where(
        and(
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
          eq(stockAdjustments.id, id),
        ),
      )
      .for('update');
    if (row === undefined) throw notFound();
    if (row.status !== 'draft') throw invalidTransition();
    if (expectedVersion !== undefined && row.version !== expectedVersion) {
      throw conflict('This adjustment was changed by someone else. Reload and try again.');
    }
    return row;
  }

  private async writeLines(
    tx: DbTransaction,
    scope: TxScope,
    adjustmentId: string,
    header: {
      reasonCode: StockAdjustmentReasonCode;
      warehouseId: string;
      source: StockAdjustmentSource;
    },
    lines: readonly StockAdjustmentLineBody[],
  ): Promise<string> {
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const itemRows = await tx
      .select({
        id: catalogItems.id,
        code: catalogItems.code,
        itemType: catalogItems.itemType,
        tracking: catalogItems.tracking,
      })
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)));
    const items = new Map<string, RuleItem>(itemRows.map((r) => [r.id, r]));
    try {
      validateLines({ reasonCode: header.reasonCode, source: header.source, lines }, items);
    } catch (error) {
      if (error instanceof AdjustmentLineError) throw this.rethrowLineError(error);
      throw error;
    }

    const locations = [
      ...new Set(lines.flatMap((l) => (l.locationId === undefined ? [] : [l.locationId]))),
    ];
    if (locations.length > 0) {
      const rows = await tx
        .select({ id: warehouseLocations.id })
        .from(warehouseLocations)
        .where(
          and(
            eq(warehouseLocations.tenantId, scope.tenantId),
            eq(warehouseLocations.organizationId, scope.organizationId),
            eq(warehouseLocations.warehouseId, header.warehouseId),
            inArray(warehouseLocations.id, locations),
          ),
        );
      const known = new Set(rows.map((r) => r.id));
      for (const id of locations) {
        if (!known.has(id)) {
          throw badRequest('Line location is not in the chosen warehouse.');
        }
      }
    }

    const accounts = [
      ...new Set(
        lines.flatMap((l) => (l.expenseAccountId === undefined ? [] : [l.expenseAccountId])),
      ),
    ];
    if (accounts.length > 0) {
      const rows = await tx
        .select({ id: expenseAccounts.id })
        .from(expenseAccounts)
        .where(
          and(
            eq(expenseAccounts.tenantId, scope.tenantId),
            eq(expenseAccounts.organizationId, scope.organizationId),
            eq(expenseAccounts.status, 'active'),
            inArray(expenseAccounts.id, accounts),
          ),
        );
      const known = new Set(rows.map((r) => r.id));
      for (const id of accounts) {
        if (!known.has(id)) throw badRequest('Choose an active expense account.');
      }
    }

    // Batches typed by name are created here; a given batch must belong to the item.
    const batchIds = new Map<string, string | null>();
    for (const line of lines) {
      if (line.batchId === undefined && line.batchNo === undefined) continue;
      if (line.batchId !== undefined) {
        const [batch] = await tx
          .select({ id: stockBatches.id })
          .from(stockBatches)
          .where(
            and(
              eq(stockBatches.tenantId, scope.tenantId),
              eq(stockBatches.organizationId, scope.organizationId),
              eq(stockBatches.itemId, line.itemId),
              eq(stockBatches.id, line.batchId),
            ),
          );
        if (batch === undefined) throw badRequest('That batch is not a batch of this item.');
        batchIds.set(line.itemId + ':' + line.batchId, line.batchId);
        continue;
      }
      if (line.batchNo === undefined) continue;
      const created = await this.ledger.ensureBatch(tx, scope, line.itemId, {
        batchNo: line.batchNo,
        expiryOn: line.expiryOn ?? null,
        manufacturedOn: null,
        vendorId: null,
      });
      batchIds.set(line.itemId + ':' + line.batchNo, created);
    }

    const pool = new Map(
      (await this.ledger.coverage(tx, scope, itemIds)).map((c) => [c.itemId, c]),
    );

    const rows: (typeof stockAdjustmentLines.$inferInsert)[] = [];
    const serialRowsByLine = new Map<number, { serialNo: string; serialId: string | null }[]>();
    let total = new Dec(0);
    for (const [index, line] of lines.entries()) {
      const lineNo = index + 1;
      const quantity = new Dec(line.quantityDelta);
      const item = items.get(line.itemId);
      const tracking = item?.tracking ?? 'none';
      const batchId =
        line.batchId ??
        (line.batchNo === undefined
          ? null
          : (batchIds.get(line.itemId + ':' + line.batchNo) ?? null));

      let value = new Dec(0);
      if (quantity.isZero()) {
        value = new Dec(line.valueNpr ?? '0').abs();
      } else if (quantity.greaterThan(0)) {
        value = roundMoney(quantity.times(new Dec(line.unitValueNpr ?? '0')));
      } else if (tracking === 'serial') {
        const units = await this.serialUnitsOf(tx, scope, line);
        value = units.reduce((sum, u) => sum.plus(new Dec(u.costNpr)), new Dec(0)).times(-1);
      } else {
        const onHand = new Dec(pool.get(line.itemId)?.onHand ?? '0');
        const poolValue = new Dec(pool.get(line.itemId)?.poolValueNpr ?? '0');
        value = onHand.isZero() ? new Dec(0) : roundMoney(quantity.times(poolValue).div(onHand));
      }
      total = total.plus(value.abs());

      rows.push({
        ...scope,
        stockAdjustmentId: adjustmentId,
        lineNo,
        itemId: line.itemId,
        locationId: line.locationId ?? null,
        batchId,
        quantityDelta: quantity.toFixed(4),
        unitValueNpr: line.unitValueNpr ?? null,
        valueNpr: value.toFixed(2),
        openingCase: line.openingCase ?? null,
        expenseAccountId: line.expenseAccountId ?? null,
      });

      if (tracking === 'serial' && (line.serialNos?.length ?? 0) > 0) {
        const named = line.serialNos ?? [];
        const units = quantity.lessThan(0) ? await this.serialUnitsOf(tx, scope, line) : [];
        serialRowsByLine.set(
          lineNo,
          named.map((serialNo) => ({
            serialNo,
            serialId:
              units.find((u) => u.serialNo.toLowerCase() === serialNo.toLowerCase())?.id ?? null,
          })),
        );
      }
    }

    // Replace the stored lines and their serial numbers.
    const old = await tx
      .select({ id: stockAdjustmentLines.id })
      .from(stockAdjustmentLines)
      .where(
        and(
          eq(stockAdjustmentLines.tenantId, scope.tenantId),
          eq(stockAdjustmentLines.organizationId, scope.organizationId),
          eq(stockAdjustmentLines.stockAdjustmentId, adjustmentId),
        ),
      );
    const oldIds = old.map((r) => r.id);
    if (oldIds.length > 0) {
      await tx
        .delete(stockAdjustmentSerials)
        .where(
          and(
            eq(stockAdjustmentSerials.tenantId, scope.tenantId),
            eq(stockAdjustmentSerials.organizationId, scope.organizationId),
            inArray(stockAdjustmentSerials.stockAdjustmentLineId, oldIds),
          ),
        );
      await tx
        .delete(stockAdjustmentLines)
        .where(
          and(
            eq(stockAdjustmentLines.tenantId, scope.tenantId),
            eq(stockAdjustmentLines.organizationId, scope.organizationId),
            inArray(stockAdjustmentLines.id, oldIds),
          ),
        );
    }
    const inserted =
      rows.length === 0
        ? []
        : await tx.insert(stockAdjustmentLines).values(rows).returning({
            id: stockAdjustmentLines.id,
            lineNo: stockAdjustmentLines.lineNo,
          });
    const serialRows = inserted.flatMap((r) =>
      (serialRowsByLine.get(r.lineNo) ?? []).map((s) => ({
        ...scope,
        stockAdjustmentLineId: r.id,
        serialNo: s.serialNo,
        serialId: s.serialId,
      })),
    );
    if (serialRows.length > 0) await tx.insert(stockAdjustmentSerials).values(serialRows);
    return total.toFixed(2);
  }

  private async serialUnitsOf(
    tx: DbTransaction,
    scope: TxScope,
    line: StockAdjustmentLineBody,
  ): Promise<{ id: string; serialNo: string; costNpr: string }[]> {
    const numbers = (line.serialNos ?? []).map((n) => n.toLowerCase());
    if (numbers.length === 0) return [];
    const rows = await tx
      .select({
        id: stockSerials.id,
        serialNo: stockSerials.serialNo,
        costNpr: stockSerials.costNpr,
        status: stockSerials.status,
        locationId: stockSerials.locationId,
        batchId: stockSerials.batchId,
      })
      .from(stockSerials)
      .where(
        and(
          eq(stockSerials.tenantId, scope.tenantId),
          eq(stockSerials.organizationId, scope.organizationId),
          eq(stockSerials.itemId, line.itemId),
          inArray(sql`lower(${stockSerials.serialNo})`, numbers),
        ),
      );
    for (const number of line.serialNos ?? []) {
      const unit = rows.find((r) => r.serialNo.toLowerCase() === number.toLowerCase());
      if (
        unit === undefined ||
        !['in_stock', 'quarantine'].includes(unit.status) ||
        unit.locationId !== (line.locationId ?? null) ||
        unit.batchId !== (line.batchId ?? null)
      ) {
        throw new ConflictException({
          code: 'serial_not_available',
          message: `Serial ${number} is not in stock at this location.`,
        });
      }
    }
    return rows;
  }

  private rethrowLineError(error: AdjustmentLineError) {
    if (error.code === 'bad_request') return badRequest(error.message);
    if (error.code === 'item_not_stock') return unprocessable('item_not_stock', error.message);
    if (error.code === 'serials_required') return unprocessable('serials_required', error.message);
    return unprocessable('batch_required', error.message);
  }

  private async storedLinesAsBody(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<StockAdjustmentLineBody[]> {
    const rows = await this.linesOf(tx, scope, id);
    const serials = await this.serialRowsOf(
      tx,
      scope,
      rows.map((r) => r.id),
    );
    return rows.map((r) => ({
      itemId: r.itemId,
      ...(r.locationId === null ? {} : { locationId: r.locationId }),
      ...(r.batchId === null ? {} : { batchId: r.batchId }),
      quantityDelta: r.quantityDelta,
      ...(r.unitValueNpr === null ? {} : { unitValueNpr: r.unitValueNpr }),
      ...(new Dec(r.quantityDelta).isZero() ? { valueNpr: r.valueNpr } : {}),
      ...(r.openingCase === null ? {} : { openingCase: r.openingCase }),
      ...(r.expenseAccountId === null ? {} : { expenseAccountId: r.expenseAccountId }),
      ...((serials.get(r.id) ?? []).length === 0
        ? {}
        : { serialNos: (serials.get(r.id) ?? []).map((s) => s.serialNo) }),
    }));
  }

  private async linesOf(tx: Db | DbTransaction, scope: TxScope, id: string): Promise<StoredLine[]> {
    return tx
      .select({
        id: stockAdjustmentLines.id,
        lineNo: stockAdjustmentLines.lineNo,
        itemId: stockAdjustmentLines.itemId,
        locationId: stockAdjustmentLines.locationId,
        batchId: stockAdjustmentLines.batchId,
        quantityDelta: stockAdjustmentLines.quantityDelta,
        unitValueNpr: stockAdjustmentLines.unitValueNpr,
        valueNpr: stockAdjustmentLines.valueNpr,
        openingCase: stockAdjustmentLines.openingCase,
        expenseAccountId: stockAdjustmentLines.expenseAccountId,
      })
      .from(stockAdjustmentLines)
      .where(
        and(
          eq(stockAdjustmentLines.tenantId, scope.tenantId),
          eq(stockAdjustmentLines.organizationId, scope.organizationId),
          eq(stockAdjustmentLines.stockAdjustmentId, id),
        ),
      )
      .orderBy(asc(stockAdjustmentLines.lineNo));
  }

  private async serialRowsOf(
    tx: Db | DbTransaction,
    scope: TxScope,
    lineIds: readonly string[],
  ): Promise<Map<string, { id: string; serialNo: string; serialId: string | null }[]>> {
    const out = new Map<string, { id: string; serialNo: string; serialId: string | null }[]>();
    if (lineIds.length === 0) return out;
    const rows = await tx
      .select({
        id: stockAdjustmentSerials.id,
        stockAdjustmentLineId: stockAdjustmentSerials.stockAdjustmentLineId,
        serialNo: stockAdjustmentSerials.serialNo,
        serialId: stockAdjustmentSerials.serialId,
      })
      .from(stockAdjustmentSerials)
      .where(
        and(
          eq(stockAdjustmentSerials.tenantId, scope.tenantId),
          eq(stockAdjustmentSerials.organizationId, scope.organizationId),
          inArray(stockAdjustmentSerials.stockAdjustmentLineId, [...lineIds]),
        ),
      )
      .orderBy(asc(stockAdjustmentSerials.serialNo));
    for (const row of rows) {
      const list = out.get(row.stockAdjustmentLineId) ?? [];
      list.push({ id: row.id, serialNo: row.serialNo, serialId: row.serialId });
      out.set(row.stockAdjustmentLineId, list);
    }
    return out;
  }

  private async assertLiveDocuments(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<void> {
    const rows = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, scope.tenantId),
          eq(documents.organizationId, scope.organizationId),
          inArray(documents.id, [...ids]),
          isNull(documents.removedAt),
        ),
      );
    if (rows.length !== new Set(ids).size) {
      throw unprocessable('evidence_required', 'Add at least one file before you submit.');
    }
  }

  private async versionsOf(
    tx: DbTransaction,
    scope: TxScope,
    documentIds: readonly string[],
  ): Promise<{ documentId: string; version: number; status: string }[]> {
    return tx
      .select({
        documentId: documentVersions.documentId,
        version: documentVersions.version,
        status: documentVersions.status,
      })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.tenantId, scope.tenantId),
          eq(documentVersions.organizationId, scope.organizationId),
          inArray(documentVersions.documentId, [...documentIds]),
        ),
      );
  }

  private async warehouseCode(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ code: warehouses.code })
      .from(warehouses)
      .where(
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          eq(warehouses.id, id),
        ),
      );
    return row?.code ?? '';
  }

  private async snapshotLines(tx: DbTransaction, scope: TxScope, id: string) {
    const rows = await tx
      .select({
        lineNo: stockAdjustmentLines.lineNo,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        locationCode: warehouseLocations.code,
        batchNo: stockBatches.batchNo,
        quantityDelta: stockAdjustmentLines.quantityDelta,
        unitValueNpr: stockAdjustmentLines.unitValueNpr,
        valueNpr: stockAdjustmentLines.valueNpr,
        openingCase: stockAdjustmentLines.openingCase,
        lineId: stockAdjustmentLines.id,
      })
      .from(stockAdjustmentLines)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, stockAdjustmentLines.tenantId),
          eq(catalogItems.id, stockAdjustmentLines.itemId),
        ),
      )
      .leftJoin(
        warehouseLocations,
        and(
          eq(warehouseLocations.tenantId, stockAdjustmentLines.tenantId),
          eq(warehouseLocations.organizationId, stockAdjustmentLines.organizationId),
          eq(warehouseLocations.id, stockAdjustmentLines.locationId),
        ),
      )
      .leftJoin(
        stockBatches,
        and(
          eq(stockBatches.tenantId, stockAdjustmentLines.tenantId),
          eq(stockBatches.organizationId, stockAdjustmentLines.organizationId),
          eq(stockBatches.id, stockAdjustmentLines.batchId),
        ),
      )
      .where(
        and(
          eq(stockAdjustmentLines.tenantId, scope.tenantId),
          eq(stockAdjustmentLines.organizationId, scope.organizationId),
          eq(stockAdjustmentLines.stockAdjustmentId, id),
        ),
      )
      .orderBy(asc(stockAdjustmentLines.lineNo));
    const serials = await this.serialRowsOf(
      tx,
      scope,
      rows.map((r) => r.lineId),
    );
    return rows.map((r) => ({
      lineNo: r.lineNo,
      itemCode: r.itemCode,
      itemName: r.itemName,
      locationCode: r.locationCode,
      batchNo: r.batchNo,
      quantityDelta: r.quantityDelta,
      unitValueNpr: r.unitValueNpr,
      valueNpr: r.valueNpr,
      openingCase: r.openingCase,
      serialNos: (serials.get(r.lineId) ?? []).map((s) => s.serialNo),
    }));
  }

  private async toView(
    q: Db | DbTransaction,
    scope: TxScope,
    id: string,
    principal: Principal,
  ): Promise<StockAdjustmentView> {
    const [row] = await q
      .select({
        id: stockAdjustments.id,
        number: stockAdjustments.number,
        reasonCode: stockAdjustments.reasonCode,
        source: stockAdjustments.source,
        warehouseCode: warehouses.code,
        status: stockAdjustments.status,
        displayName: users.displayName,
        email: users.email,
        occurredOn: stockAdjustments.occurredOn,
        totalValueNpr: stockAdjustments.totalValueNpr,
        sourceId: stockAdjustments.sourceId,
        warehouseId: stockAdjustments.warehouseId,
        note: stockAdjustments.note,
        requestedBy: stockAdjustments.requestedBy,
        approvalRequestId: stockAdjustments.approvalRequestId,
        submittedAt: stockAdjustments.submittedAt,
        decidedAt: stockAdjustments.decidedAt,
        version: stockAdjustments.version,
      })
      .from(stockAdjustments)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, stockAdjustments.tenantId),
          eq(warehouses.organizationId, stockAdjustments.organizationId),
          eq(warehouses.id, stockAdjustments.warehouseId),
        ),
      )
      .innerJoin(
        users,
        and(
          eq(users.tenantId, stockAdjustments.tenantId),
          eq(users.id, stockAdjustments.requestedBy),
        ),
      )
      .where(
        and(
          eq(stockAdjustments.tenantId, scope.tenantId),
          eq(stockAdjustments.organizationId, scope.organizationId),
          eq(stockAdjustments.id, id),
        ),
      );
    if (row === undefined) throw notFound();

    const lines = await q
      .select({
        id: stockAdjustmentLines.id,
        lineNo: stockAdjustmentLines.lineNo,
        itemId: stockAdjustmentLines.itemId,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        tracking: catalogItems.tracking,
        unitCode: salesUnits.code,
        locationId: stockAdjustmentLines.locationId,
        locationCode: warehouseLocations.code,
        batchId: stockAdjustmentLines.batchId,
        batchNo: stockBatches.batchNo,
        quantityDelta: stockAdjustmentLines.quantityDelta,
        unitValueNpr: stockAdjustmentLines.unitValueNpr,
        valueNpr: stockAdjustmentLines.valueNpr,
        openingCase: stockAdjustmentLines.openingCase,
        expenseAccountId: stockAdjustmentLines.expenseAccountId,
      })
      .from(stockAdjustmentLines)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, stockAdjustmentLines.tenantId),
          eq(catalogItems.id, stockAdjustmentLines.itemId),
        ),
      )
      .innerJoin(
        salesUnits,
        and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
      )
      .leftJoin(
        warehouseLocations,
        and(
          eq(warehouseLocations.tenantId, stockAdjustmentLines.tenantId),
          eq(warehouseLocations.organizationId, stockAdjustmentLines.organizationId),
          eq(warehouseLocations.id, stockAdjustmentLines.locationId),
        ),
      )
      .leftJoin(
        stockBatches,
        and(
          eq(stockBatches.tenantId, stockAdjustmentLines.tenantId),
          eq(stockBatches.organizationId, stockAdjustmentLines.organizationId),
          eq(stockBatches.id, stockAdjustmentLines.batchId),
        ),
      )
      .where(
        and(
          eq(stockAdjustmentLines.tenantId, scope.tenantId),
          eq(stockAdjustmentLines.organizationId, scope.organizationId),
          eq(stockAdjustmentLines.stockAdjustmentId, id),
        ),
      )
      .orderBy(asc(stockAdjustmentLines.lineNo));

    const serials = await this.serialRowsOf(
      q,
      scope,
      lines.map((l) => l.id),
    );

    const versions = await this.documents.listForOwner(scope, STOCK_ADJUSTMENT_OWNER_TYPE, id, q);
    const newest = new Map<string, DocumentVersionDto>();
    for (const version of versions) {
      if (version.status === 'rejected') continue;
      const current = newest.get(version.documentId);
      if (current === undefined || version.version > current.version) {
        newest.set(version.documentId, version);
      }
    }
    const files = [...newest.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((v) => ({
        documentId: v.documentId,
        filename: v.filename,
        scanStatus: v.status,
      }));

    let management: boolean;
    if (row.status === 'draft') {
      const limit = await this.settings.get(scope, 'inventory.adjustment.management_npr');
      management = needsManagement(row.totalValueNpr, limit);
    } else {
      management = await this.frozenNeedsManagement(q, scope, row.approvalRequestId);
    }

    const showValue = can(principal, 'inventory.cost.read').allowed;
    const canEdit =
      row.status === 'draft' && can(principal, 'inventory.adjustment.request').allowed;
    return {
      id: row.id,
      number: row.number,
      reasonCode: row.reasonCode,
      source: row.source,
      warehouseCode: row.warehouseCode,
      status: row.status,
      requestedByName: row.displayName ?? row.email ?? 'Unknown user',
      occurredOn: row.occurredOn,
      ...(showValue ? { totalValueNpr: row.totalValueNpr } : {}),
      sourceId: row.sourceId,
      warehouseId: row.warehouseId,
      note: row.note,
      requestedBy: row.requestedBy,
      approvalRequestId: row.approvalRequestId,
      needsManagement: management,
      submittedAt: row.submittedAt === null ? null : row.submittedAt.toISOString(),
      decidedAt: row.decidedAt === null ? null : row.decidedAt.toISOString(),
      version: row.version,
      files,
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        itemId: l.itemId,
        itemCode: l.itemCode,
        itemName: l.itemName,
        tracking: l.tracking,
        unitCode: l.unitCode,
        locationId: l.locationId,
        locationCode: l.locationCode,
        batchId: l.batchId,
        batchNo: l.batchNo,
        quantityDelta: l.quantityDelta,
        ...(showValue ? { unitValueNpr: l.unitValueNpr, valueNpr: l.valueNpr } : {}),
        openingCase: l.openingCase,
        expenseAccountId: l.expenseAccountId,
        serialNos: (serials.get(l.id) ?? []).map((s) => s.serialNo),
      })),
      can: { edit: canEdit, submit: canEdit && files.length > 0, discard: canEdit },
    };
  }

  private async frozenNeedsManagement(
    q: Db | DbTransaction,
    scope: TxScope,
    requestId: string | null,
  ): Promise<boolean> {
    if (requestId === null) return false;
    const [request] = await q
      .select({ facts: approvalRequests.facts })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.tenantId, scope.tenantId),
          eq(approvalRequests.organizationId, scope.organizationId),
          eq(approvalRequests.id, requestId),
        ),
      );
    const facts = request?.facts as { needsManagement?: unknown } | undefined;
    return facts?.needsManagement === true;
  }

  private async notifyBlocked(
    tx: DbTransaction,
    tenantId: string,
    n: BlockedNotice,
  ): Promise<void> {
    for (const role of await this.approvals.blockedNoticeRoles(tenantId)) {
      await this.notify.notifyRole(tx, role, {
        title: `Approval blocked: ${n.reference}`,
        body: `${n.reference} cannot be submitted: ${n.reason}`,
        link: BLOCKED_NOTICE_LINK,
        email: {
          template: 'approval.blocked',
          vars: {
            documentNumber: n.reference,
            documentType: 'stock_adjustment',
            reason: n.reason,
            linkPath: BLOCKED_NOTICE_LINK,
          },
        },
        dedupeKey: `stock_adjustment:${n.requestId}:blocked:${n.rowVersion}`,
      });
    }
  }
}

function newestNonRejectedStatus(
  versions: readonly { version: number; status: string }[],
): string | undefined {
  let newest: { version: number; status: string } | undefined;
  for (const version of versions) {
    if (version.status === 'rejected') continue;
    if (newest === undefined || version.version > newest.version) newest = version;
  }
  return newest?.status;
}
