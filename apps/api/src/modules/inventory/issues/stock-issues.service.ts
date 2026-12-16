import type {
  CreateStockIssueBody,
  IssueProjectOption,
  ListIssueProjectsQuery,
  ListStockIssuesQuery,
  PostStockIssueBody,
  ReverseStockIssueBody,
  StockIssueLineBody,
  StockIssueListItem,
  StockIssueView,
  StockIssueVersionBody,
  UpdateStockIssueBody,
} from '@bos/contracts';
import {
  catalogItems,
  costCenters,
  departments,
  projects,
  stockIssueLines,
  stockIssues,
  stockIssueSerials,
  stockMovements,
  warehouseLocations,
  warehouses,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import type { StockInLine, StockOutLine } from '../stock/stock-ledger.types';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import { StockIssuesCaller } from './stock-issues.caller';
import {
  invalidTransition,
  issueConfirmedEvent,
  issueReversedEvent,
  notFound,
  overReturn,
  STOCK_ISSUE_AUDIT_ENTITY,
  STOCK_ISSUE_SERIES,
  unprocessable,
} from './stock-issue.rules';
import { listIssueProjects, listStockIssues, loadStockIssueView } from './stock-issues.read';

type Head = {
  purpose: 'project' | 'internal_use' | 'fixed_asset';
  projectId: string | null;
  costCenterId: string | null;
  departmentId: string;
  warehouseId: string;
};

@Injectable()
export class StockIssuesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockIssuesCaller,
    private readonly stock: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  list(query: ListStockIssuesQuery): Promise<{ rows: StockIssueListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => listStockIssues(tx, scope, query), READ_ONLY);
  }

  get(id: string): Promise<StockIssueView> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.view(tx, scope, id), READ_ONLY);
  }

  /** Tenant-scoped existence check used before a path route parses a command body. */
  assertExists(id: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select({ id: stockIssues.id })
          .from(stockIssues)
          .where(scoped(scope).where(stockIssues, eq(stockIssues.id, id)))
          .limit(1);
        if (!row) throw notFound('Issue');
      },
      READ_ONLY,
    );
  }

  projects(query: ListIssueProjectsQuery): Promise<IssueProjectOption[]> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => listIssueProjects(tx, scope, query), READ_ONLY);
  }

  create(body: CreateStockIssueBody, key: string): Promise<StockIssueView> {
    return this.command('inventory.issue.create', key, null, body, 201, async (tx, scope) => {
      const { actor } = this.caller.current();
      const head: Head = {
        purpose: body.purpose,
        projectId: body.projectId ?? null,
        costCenterId: body.costCenterId ?? null,
        departmentId: body.departmentId,
        warehouseId: body.warehouseId,
      };
      await this.checkHead(tx, scope, head);
      await this.checkLines(tx, scope, head.warehouseId, body.lines);
      const [row] = await tx
        .insert(stockIssues)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          purpose: head.purpose,
          projectId: head.projectId,
          costCenterId: head.costCenterId,
          departmentId: head.departmentId,
          warehouseId: head.warehouseId,
          reason: body.reason ?? null,
          createdBy: actor.id,
        })
        .returning();
      if (!row) throw new Error('stock issue was not inserted');
      await this.writeLines(tx, scope, row.id, body.lines);
      return this.view(tx, scope, row.id);
    });
  }

  update(id: string, body: UpdateStockIssueBody, key: string): Promise<StockIssueView> {
    return this.command('inventory.issue.update', key, id, body, 200, async (tx, scope) => {
      const row = await this.lockIssue(tx, scope, id, body.expectedVersion);
      const head: Head = {
        purpose: body.purpose ?? row.purpose,
        projectId: body.projectId === undefined ? row.projectId : body.projectId,
        costCenterId: body.costCenterId === undefined ? row.costCenterId : body.costCenterId,
        departmentId: body.departmentId ?? row.departmentId,
        warehouseId: body.warehouseId ?? row.warehouseId,
      };
      await this.checkHead(tx, scope, head);
      const oldLines = await this.storedLines(tx, scope, id);
      const linesToCheck =
        body.lines ??
        (body.warehouseId !== undefined && body.warehouseId !== row.warehouseId
          ? oldLines.map((line) => ({
              itemId: line.itemId,
              locationId: line.locationId,
              batchId: line.batchId ?? undefined,
              quantity: line.quantity,
            }))
          : null);
      if (linesToCheck !== null) await this.checkLines(tx, scope, head.warehouseId, linesToCheck);

      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft issue can be changed.');
      }

      if (body.lines !== undefined) {
        const lineIds = oldLines.map((line) => line.id);
        if (lineIds.length > 0) {
          await tx
            .delete(stockIssueSerials)
            .where(
              and(
                eq(stockIssueSerials.tenantId, scope.tenantId),
                eq(stockIssueSerials.organizationId, scope.organizationId),
                inArray(stockIssueSerials.stockIssueLineId, lineIds),
              ),
            );
        }
        await tx
          .delete(stockIssueLines)
          .where(
            and(
              eq(stockIssueLines.tenantId, scope.tenantId),
              eq(stockIssueLines.organizationId, scope.organizationId),
              eq(stockIssueLines.stockIssueId, id),
            ),
          );
        await this.writeLines(tx, scope, id, body.lines);
      }

      const patch: Partial<typeof stockIssues.$inferInsert> = { updatedAt: new Date() };
      if (body.purpose !== undefined) patch.purpose = head.purpose;
      if (body.projectId !== undefined) patch.projectId = head.projectId;
      if (body.costCenterId !== undefined) patch.costCenterId = head.costCenterId;
      if (body.departmentId !== undefined) patch.departmentId = head.departmentId;
      if (body.warehouseId !== undefined) patch.warehouseId = head.warehouseId;
      if (body.reason !== undefined) patch.reason = body.reason;
      await updateVersioned(tx, stockIssues, id, body.expectedVersion, patch);
      return this.view(tx, scope, id);
    });
  }

  post(id: string, body: PostStockIssueBody, key: string): Promise<StockIssueView> {
    return this.command('inventory.issue.post', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockIssue(tx, scope, id, body.expectedVersion);
      await this.checkHead(tx, scope, row);
      const stored = await this.storedLines(tx, scope, id);
      const serials = await this.serialsByLine(
        tx,
        scope,
        stored.map((line) => line.id),
      );
      const lines = stored.map((line) => ({
        itemId: line.itemId,
        locationId: line.locationId,
        batchId: line.batchId ?? undefined,
        quantity: line.quantity,
        serialIds: serials.get(line.id) ?? [],
      }));
      await this.checkLines(tx, scope, row.warehouseId, lines);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft issue can be changed.');
      }

      const posted = await this.stock.postOut(
        tx,
        scope,
        actor,
        { sourceType: 'stock_issue', sourceId: id, occurredOn: body.occurredOn },
        stored.map(
          (line) =>
            ({
              sourceLineId: line.id,
              movementType: 'issue',
              itemId: line.itemId,
              place: {
                warehouseId: row.warehouseId,
                locationId: line.locationId,
                batchId: line.batchId,
              },
              quantity: line.quantity,
              serialIds: serials.get(line.id) ?? [],
            }) satisfies StockOutLine,
        ),
      );
      const costByLine = new Map<string, string>();
      for (const movement of posted) {
        const costNpr = new Dec(movement.valueNpr).abs().toFixed(2);
        costByLine.set(movement.sourceLineId, costNpr);
        await tx
          .update(stockIssueLines)
          .set({ costNpr, updatedAt: new Date() })
          .where(
            and(
              eq(stockIssueLines.tenantId, scope.tenantId),
              eq(stockIssueLines.organizationId, scope.organizationId),
              eq(stockIssueLines.id, movement.sourceLineId),
            ),
          );
      }

      const number = await this.numbering.issue(tx, STOCK_ISSUE_SERIES, new Date());
      await updateVersioned(tx, stockIssues, id, body.expectedVersion, {
        status: 'posted',
        occurredOn: body.occurredOn,
        postedAt: new Date(),
        postedBy: actor.id,
        number: number.number,
        numberSeq: number.seq,
        fiscalYear: number.fiscalYear,
        updatedAt: new Date(),
      });
      const event = issueConfirmedEvent({
        issueId: id,
        number: number.number,
        occurredOn: body.occurredOn,
        purpose: row.purpose,
        projectId: row.projectId,
        costCenterId: row.costCenterId,
        departmentId: row.departmentId,
        costs: posted.map((movement) => ({
          categoryId: movement.categoryId,
          costNpr:
            costByLine.get(movement.sourceLineId) ?? new Dec(movement.valueNpr).abs().toFixed(2),
        })),
      });
      if (event) await this.posting.post(tx, scope, actor, event);
      const after = await this.view(tx, scope, id);
      const totalCost = posted.reduce(
        (total, movement) => total.plus(new Dec(movement.valueNpr).abs()),
        new Dec(0),
      );
      await this.audit.record(tx, {
        action: 'inventory.issue.posted',
        entityType: STOCK_ISSUE_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: {
          occurredOn: body.occurredOn,
          costNpr: totalCost.toFixed(2),
          eventSent: event !== null,
        },
      });
      return after;
    });
  }

  discard(id: string, body: StockIssueVersionBody, key: string): Promise<StockIssueView> {
    return this.command('inventory.issue.discard', key, id, body, 200, async (tx, scope) => {
      const row = await this.lockIssue(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft issue can be changed.');
      }
      await updateVersioned(tx, stockIssues, id, body.expectedVersion, {
        status: 'discarded',
        updatedAt: new Date(),
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.issue.discarded',
        entityType: STOCK_ISSUE_AUDIT_ENTITY,
        entityId: id,
        after,
      });
      return after;
    });
  }

  reverse(id: string, body: ReverseStockIssueBody, key: string): Promise<StockIssueView> {
    return this.command('inventory.issue.reverse', key, id, body, 201, async (tx, scope) => {
      const { actor } = this.caller.current();
      const original = await this.lockIssue(tx, scope, id, null);
      if (original.status !== 'posted') {
        throw invalidTransition('Only a posted issue can be undone.');
      }
      if (original.reversesIssueId !== null) {
        throw invalidTransition('An undo cannot be undone.');
      }
      const [existing] = await tx
        .select({ id: stockIssues.id })
        .from(stockIssues)
        .where(
          and(
            eq(stockIssues.tenantId, scope.tenantId),
            eq(stockIssues.organizationId, scope.organizationId),
            eq(stockIssues.reversesIssueId, id),
            eq(stockIssues.status, 'posted'),
          ),
        )
        .limit(1);
      if (existing) throw invalidTransition('This issue has already been undone.');
      if (original.occurredOn && body.occurredOn < original.occurredOn) {
        throw unprocessable('The undo date cannot be before the issue date.');
      }

      const originalLines = await this.storedLines(tx, scope, id);
      const serials = await this.serialsByLine(
        tx,
        scope,
        originalLines.map((line) => line.id),
      );
      const byId = new Map(originalLines.map((line) => [line.id, line]));
      const submitted = new Map<string, ReverseStockIssueBody['lines'][number]>();
      for (const line of body.lines) {
        if (!byId.has(line.issueLineId)) throw notFound('Issue');
        if (submitted.has(line.issueLineId)) {
          throw unprocessable(
            'An issue is undone as a whole. Include every line with its full quantity.',
          );
        }
        const originalLine = byId.get(line.issueLineId)!;
        if (new Dec(line.quantity).greaterThan(originalLine.quantity)) throw overReturn();
        submitted.set(line.issueLineId, line);
      }
      let whole = submitted.size === originalLines.length;
      for (const line of originalLines) {
        const request = submitted.get(line.id);
        if (!request || !new Dec(request.quantity).equals(line.quantity)) {
          whole = false;
          continue;
        }
        const expectedSerials = [...(serials.get(line.id) ?? [])]
          .map((value) => value.toLowerCase())
          .sort();
        const sentSerials = [...(request.serialIds ?? [])]
          .map((value) => value.toLowerCase())
          .sort();
        if (
          expectedSerials.length !== sentSerials.length ||
          expectedSerials.some((value, index) => value !== sentSerials[index])
        ) {
          whole = false;
        }
      }
      if (!whole) {
        throw unprocessable(
          'An issue is undone as a whole. Include every line with its full quantity.',
        );
      }

      const movementRows = await tx
        .select({
          id: stockMovements.id,
          sourceLineId: stockMovements.sourceLineId,
        })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.tenantId, scope.tenantId),
            eq(stockMovements.organizationId, scope.organizationId),
            eq(stockMovements.sourceType, 'stock_issue'),
            eq(stockMovements.sourceId, id),
            eq(stockMovements.movementType, 'issue'),
          ),
        );
      const movementByLine = new Map(
        movementRows.map((movement) => [movement.sourceLineId, movement.id]),
      );
      const [reversal] = await tx
        .insert(stockIssues)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          purpose: original.purpose,
          projectId: original.projectId,
          costCenterId: original.costCenterId,
          departmentId: original.departmentId,
          warehouseId: original.warehouseId,
          reversesIssueId: id,
          reason: body.reason,
          createdBy: actor.id,
        })
        .returning();
      if (!reversal) throw new Error('stock issue reversal was not inserted');

      const inLines: StockInLine[] = [];
      for (const [index, originalLine] of originalLines.entries()) {
        const [line] = await tx
          .insert(stockIssueLines)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            stockIssueId: reversal.id,
            lineNo: index + 1,
            itemId: originalLine.itemId,
            locationId: originalLine.locationId,
            batchId: originalLine.batchId,
            quantity: originalLine.quantity,
            costNpr: originalLine.costNpr,
            reversesIssueLineId: originalLine.id,
          })
          .returning({ id: stockIssueLines.id });
        if (!line) throw new Error('stock issue reversal line was not inserted');
        const serialIds = serials.get(originalLine.id) ?? [];
        if (serialIds.length > 0) {
          await tx.insert(stockIssueSerials).values(
            serialIds.map((serialId) => ({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              stockIssueLineId: line.id,
              serialId,
            })),
          );
        }
        const movementId = movementByLine.get(originalLine.id);
        if (!movementId) throw new Error('stock issue movement is missing');
        if (originalLine.costNpr === null) throw new Error('posted stock issue line has no cost');
        inLines.push({
          sourceLineId: line.id,
          movementType: 'issue_reversal',
          itemId: originalLine.itemId,
          place: {
            warehouseId: original.warehouseId,
            locationId: originalLine.locationId,
            batchId: originalLine.batchId,
          },
          quantity: originalLine.quantity,
          valueNpr: originalLine.costNpr,
          ...(serialIds.length > 0 ? { returningSerialIds: serialIds } : {}),
          reversesMovementId: movementId,
        });
      }
      await this.stock.postIn(
        tx,
        scope,
        actor,
        { sourceType: 'stock_issue', sourceId: reversal.id, occurredOn: body.occurredOn },
        inLines,
      );
      const number = await this.numbering.issue(tx, STOCK_ISSUE_SERIES, new Date());
      await updateVersioned(tx, stockIssues, reversal.id, 1, {
        status: 'posted',
        occurredOn: body.occurredOn,
        postedAt: new Date(),
        postedBy: actor.id,
        number: number.number,
        numberSeq: number.seq,
        fiscalYear: number.fiscalYear,
        updatedAt: new Date(),
      });

      const totalOriginalCost = originalLines.reduce(
        (total, line) => total.plus(line.costNpr ?? '0'),
        new Dec(0),
      );
      if (totalOriginalCost.greaterThan(0)) {
        await this.posting.post(
          tx,
          scope,
          actor,
          issueReversedEvent({
            reversalId: reversal.id,
            number: number.number,
            occurredOn: body.occurredOn,
            originalId: id,
          }),
        );
      }
      const after = await this.view(tx, scope, reversal.id);
      await this.audit.record(tx, {
        action: 'inventory.issue.reversed',
        entityType: STOCK_ISSUE_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: { reversalId: reversal.id, reason: body.reason },
      });
      return after;
    });
  }

  private opts() {
    const { principal } = this.caller.current();
    return {
      showCost: can(principal, 'inventory.cost.read').allowed,
      mayMove: can(principal, 'inventory.stock.move').allowed,
    };
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  private view(tx: DbTransaction, scope: TxScope, id: string): Promise<StockIssueView> {
    return loadStockIssueView(tx, scope, id, this.opts());
  }

  private async lockIssue(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion: number | null,
  ) {
    const [row] = await tx
      .select()
      .from(stockIssues)
      .where(scoped(scope).where(stockIssues, eq(stockIssues.id, id)))
      .for('update');
    if (!row) throw notFound('Issue');
    if (expectedVersion !== null && row.version !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This record was changed by someone else; reload it and try again',
      });
    }
    return row;
  }

  private async checkHead(tx: DbTransaction, scope: TxScope, head: Head): Promise<void> {
    if (head.purpose !== 'project' && head.projectId !== null) {
      throw unprocessable('A project is named only when the purpose is Project.');
    }
    if (head.purpose === 'project') {
      if (head.projectId === null) {
        throw unprocessable('Stock can be issued only to an open project.');
      }
      const [project] = await tx
        .select({ status: projects.status })
        .from(projects)
        .where(scoped(scope).where(projects, eq(projects.id, head.projectId)));
      if (!project) throw notFound('Project');
      if (
        !(
          ['planned', 'active', 'on_hold', 'awaiting_customer', 'uat'] as readonly string[]
        ).includes(project.status)
      ) {
        throw unprocessable('Stock can be issued only to an open project.');
      }
    }
    const [department] = await tx
      .select({ status: departments.status })
      .from(departments)
      .where(scoped(scope).where(departments, eq(departments.id, head.departmentId)));
    if (!department) throw notFound('Department');
    if (department.status === 'retired') throw unprocessable('This department is retired.');

    if (head.costCenterId !== null) {
      const [costCenter] = await tx
        .select({ active: costCenters.active })
        .from(costCenters)
        .where(scoped(scope).where(costCenters, eq(costCenters.id, head.costCenterId)));
      if (!costCenter) throw notFound('Cost centre');
      if (!costCenter.active) throw unprocessable('This cost centre is inactive.');
    }
    const [warehouse] = await tx
      .select({ status: warehouses.status })
      .from(warehouses)
      .where(scoped(scope).where(warehouses, eq(warehouses.id, head.warehouseId)));
    if (!warehouse) throw notFound('Warehouse');
    if (warehouse.status === 'retired') throw unprocessable('This warehouse is retired.');
  }

  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    warehouseId: string,
    lines: readonly StockIssueLineBody[],
  ): Promise<void> {
    if (lines.length === 0) return;
    const itemIds = [...new Set(lines.map((line) => line.itemId))];
    const itemRows = await tx
      .select({
        id: catalogItems.id,
        code: catalogItems.code,
        name: catalogItems.name,
        itemType: catalogItems.itemType,
        status: catalogItems.status,
      })
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)));
    const itemById = new Map(itemRows.map((item) => [item.id, item]));
    const locationIds = [...new Set(lines.map((line) => line.locationId))];
    const locationRows = await tx
      .select({
        id: warehouseLocations.id,
        warehouseId: warehouseLocations.warehouseId,
        kind: warehouseLocations.kind,
      })
      .from(warehouseLocations)
      .where(
        and(
          eq(warehouseLocations.tenantId, scope.tenantId),
          eq(warehouseLocations.organizationId, scope.organizationId),
          inArray(warehouseLocations.id, locationIds),
        ),
      );
    const locationById = new Map(locationRows.map((location) => [location.id, location]));

    for (const line of lines) {
      const item = itemById.get(line.itemId);
      if (!item) throw notFound('Item');
      if (item.itemType !== 'stock') {
        throw new UnprocessableEntityException({
          code: 'item_not_stock',
          message: item.code + ' ' + item.name + ' is not a stock item.',
        });
      }
      if (item.status === 'retired') {
        throw new UnprocessableEntityException({
          code: 'item_retired',
          message: item.code + ' ' + item.name + ' is retired.',
        });
      }
      const location = locationById.get(line.locationId);
      if (!location) throw notFound('Location');
      if (location.warehouseId !== warehouseId || location.kind !== 'storage') {
        throw unprocessable('Stock can be issued only from a storage location of this warehouse.');
      }
    }
  }

  private async writeLines(
    tx: DbTransaction,
    scope: TxScope,
    issueId: string,
    lines: readonly StockIssueLineBody[],
  ): Promise<void> {
    for (const [index, body] of lines.entries()) {
      const [line] = await tx
        .insert(stockIssueLines)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          stockIssueId: issueId,
          lineNo: index + 1,
          itemId: body.itemId,
          locationId: body.locationId,
          batchId: body.batchId ?? null,
          quantity: body.quantity,
        })
        .returning({ id: stockIssueLines.id });
      if (!line) throw new Error('stock issue line was not inserted');
      if (body.serialIds && body.serialIds.length > 0) {
        await tx.insert(stockIssueSerials).values(
          body.serialIds.map((serialId) => ({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            stockIssueLineId: line.id,
            serialId,
          })),
        );
      }
    }
  }

  private storedLines(tx: DbTransaction, scope: TxScope, issueId: string) {
    return tx
      .select({
        id: stockIssueLines.id,
        itemId: stockIssueLines.itemId,
        locationId: stockIssueLines.locationId,
        batchId: stockIssueLines.batchId,
        quantity: stockIssueLines.quantity,
        costNpr: stockIssueLines.costNpr,
      })
      .from(stockIssueLines)
      .where(
        and(
          eq(stockIssueLines.tenantId, scope.tenantId),
          eq(stockIssueLines.organizationId, scope.organizationId),
          eq(stockIssueLines.stockIssueId, issueId),
        ),
      )
      .orderBy(asc(stockIssueLines.lineNo));
  }

  private async serialsByLine(
    tx: DbTransaction,
    scope: TxScope,
    lineIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    if (lineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        lineId: stockIssueSerials.stockIssueLineId,
        serialId: stockIssueSerials.serialId,
      })
      .from(stockIssueSerials)
      .where(
        and(
          eq(stockIssueSerials.tenantId, scope.tenantId),
          eq(stockIssueSerials.organizationId, scope.organizationId),
          inArray(stockIssueSerials.stockIssueLineId, [...lineIds]),
        ),
      );
    const result = new Map<string, string[]>();
    for (const row of rows) {
      const ids = result.get(row.lineId) ?? [];
      ids.push(row.serialId);
      result.set(row.lineId, ids);
    }
    return result;
  }
}
