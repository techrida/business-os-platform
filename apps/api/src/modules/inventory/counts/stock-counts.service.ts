import {
  canTransitionStockCount,
  STOCK_COUNT_STATUS_LABEL,
  type DocumentVersionDto,
  type ListStockCountsQuery,
  type StockCountListItem,
  type StockCountStatus,
  type StockCountView,
  type StockCountVersionBody,
  type CreateStockCountBody,
  type PutStockCountLinesBody,
  type StockAdjustmentLineBody,
} from '@bos/contracts';
import {
  catalogCategories,
  catalogItems,
  salesUnits,
  stockAdjustments,
  stockBalances,
  stockBatches,
  stockCountLines,
  stockCounts,
  stockCountSerials,
  stockItemCosts,
  stockSerials,
  users,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Dec } from '@bos/money-rules';
import { kathmanduDateString } from '@bos/locale';
import { and, asc, count, desc, eq, ilike, inArray, notInArray, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import { can } from '../../../platform/authz/can';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import {
  assertNotInfected,
  newestNonRejected,
  DocumentsService,
} from '../../../platform/documents/documents.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import {
  computeLineVariance,
  countVariance,
  COUNTABLE_LOCATION_KINDS,
  matchSerials,
  STOCK_COUNT_AUDIT_ENTITY,
  STOCK_COUNT_OWNER_TYPE,
  STOCK_COUNT_SERIES,
  unitCostOf,
} from './stock-count.rules';
import { StockCountsCaller } from './stock-counts.caller';

export const STOCK_COUNT_CLOCK = Symbol('STOCK_COUNT_CLOCK');

const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Stock count not found' });
const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
const lineKey = (itemId: string, locationId: string, batchId: string | null) =>
  `${itemId}:${locationId}:${batchId ?? ''}`;

type CountHead = typeof stockCounts.$inferSelect;
type CountLineRow = {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  tracking: 'none' | 'serial' | 'batch';
  unitCode: string;
  locationId: string;
  locationCode: string;
  batchId: string | null;
  batchNo: string | null;
  countedQuantity: string | null;
  countedBy: string | null;
  displayName: string | null;
  email: string | null;
  systemQuantity: string | null;
  varianceQuantity: string | null;
  varianceValueNpr: string | null;
};

@Injectable()
export class StockCountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockCountsCaller,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    private readonly adjustments: StockAdjustmentsService,
    @Optional() @Inject(STOCK_COUNT_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: ListStockCountsQuery): Promise<{ rows: StockCountListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where: SQL[] = [
          eq(stockCounts.tenantId, scope.tenantId),
          eq(stockCounts.organizationId, scope.organizationId),
        ];
        if (query.status?.length) where.push(inArray(stockCounts.status, query.status));
        if (query.warehouseId?.length)
          where.push(inArray(stockCounts.warehouseId, query.warehouseId));
        if (query.q !== undefined) where.push(ilike(stockCounts.number, likePattern(query.q)));
        const [totalRow] = await tx
          .select({ total: count() })
          .from(stockCounts)
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, stockCounts.tenantId),
              eq(warehouses.organizationId, stockCounts.organizationId),
              eq(warehouses.id, stockCounts.warehouseId),
            ),
          )
          .where(and(...where));
        const page = await tx
          .select({
            id: stockCounts.id,
            number: stockCounts.number,
            warehouseCode: warehouses.code,
            scope: stockCounts.scope,
            blind: stockCounts.blind,
            status: stockCounts.status,
            startedAt: stockCounts.startedAt,
            submittedAt: stockCounts.submittedAt,
            createdAt: stockCounts.createdAt,
          })
          .from(stockCounts)
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, stockCounts.tenantId),
              eq(warehouses.organizationId, stockCounts.organizationId),
              eq(warehouses.id, stockCounts.warehouseId),
            ),
          )
          .where(and(...where))
          .orderBy(desc(stockCounts.createdAt), desc(stockCounts.id))
          .limit(query.limit)
          .offset(query.offset);
        const lineCounts = new Map<string, { total: number; counted: number }>();
        if (page.length > 0) {
          const aggregates = await tx
            .select({
              countId: stockCountLines.stockCountId,
              total: count(),
              counted: sql<number>`count(*) filter (where ${stockCountLines.countedQuantity} is not null)::int`,
            })
            .from(stockCountLines)
            .where(
              and(
                eq(stockCountLines.tenantId, scope.tenantId),
                eq(stockCountLines.organizationId, scope.organizationId),
                inArray(
                  stockCountLines.stockCountId,
                  page.map((row) => row.id),
                ),
              ),
            )
            .groupBy(stockCountLines.stockCountId);
          for (const aggregate of aggregates) {
            lineCounts.set(aggregate.countId, {
              total: Number(aggregate.total),
              counted: Number(aggregate.counted),
            });
          }
        }
        return {
          rows: page.map((row) => {
            const totals = lineCounts.get(row.id) ?? { total: 0, counted: 0 };
            return {
              id: row.id,
              number: row.number,
              warehouseCode: row.warehouseCode,
              scopeKind: row.scope.kind,
              blind: row.blind,
              status: row.status,
              lineCount: totals.total,
              countedLineCount: totals.counted,
              startedAt: row.startedAt?.toISOString() ?? null,
              submittedAt: row.submittedAt?.toISOString() ?? null,
            };
          }),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.toView(tx, scope, id, principal), READ_ONLY);
  }

  async create(body: CreateStockCountBody, idempotencyKey: string): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.create',
          key: idempotencyKey,
          body: { id: null, body, organizationId: scope.organizationId },
        },
        async (t) => ({
          status: 201,
          response: await this.createInTx(t, scope, actor, body, principal),
        }),
      );
      return done.response;
    });
  }

  async start(
    id: string,
    body: StockCountVersionBody,
    idempotencyKey: string,
  ): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.start',
          key: idempotencyKey,
          body: { id, body, organizationId: scope.organizationId },
        },
        async (t) => {
          const row = await this.lockCount(t, scope, id, body.expectedVersion);
          this.assertTransition(row, 'counting');
          const places = await t
            .select({
              itemId: stockBalances.itemId,
              locationId: stockBalances.locationId,
              batchId: stockBalances.batchId,
            })
            .from(stockBalances)
            .innerJoin(
              warehouseLocations,
              and(
                eq(warehouseLocations.tenantId, stockBalances.tenantId),
                eq(warehouseLocations.organizationId, stockBalances.organizationId),
                eq(warehouseLocations.id, stockBalances.locationId),
              ),
            )
            .innerJoin(
              catalogItems,
              and(
                eq(catalogItems.tenantId, stockBalances.tenantId),
                eq(catalogItems.id, stockBalances.itemId),
              ),
            )
            .where(
              and(
                eq(stockBalances.tenantId, scope.tenantId),
                eq(stockBalances.organizationId, scope.organizationId),
                eq(stockBalances.warehouseId, row.warehouseId),
                inArray(warehouseLocations.kind, COUNTABLE_LOCATION_KINDS),
                ...(row.scope.kind === 'locations'
                  ? [inArray(stockBalances.locationId, row.scope.locationIds)]
                  : []),
                ...(row.scope.kind === 'categories'
                  ? [inArray(catalogItems.categoryId, row.scope.categoryIds)]
                  : []),
              ),
            );
          if (places.length === 0) {
            throw badRequest('Nothing to count: the chosen places hold no stock records.');
          }
          await t.insert(stockCountLines).values(
            places.map((place) => ({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              stockCountId: id,
              itemId: place.itemId,
              locationId: place.locationId,
              batchId: place.batchId,
            })),
          );
          const issued = await this.numbering.issue(t, STOCK_COUNT_SERIES, now);
          await t
            .update(stockCounts)
            .set({
              status: 'counting',
              startedAt: now,
              startedBy: actor.id,
              number: issued.number,
              numberSeq: issued.seq,
              fiscalYear: issued.fiscalYear,
              version: row.version + 1,
              updatedAt: now,
            })
            .where(
              and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)),
            );
          await this.audit.record(t, {
            action: 'inventory.count.started',
            entityType: STOCK_COUNT_AUDIT_ENTITY,
            entityId: id,
            after: { status: 'counting', number: issued.number },
          });
          return { status: 200, response: await this.toView(t, scope, id, principal) };
        },
      );
      return done.response;
    });
  }

  async putLines(
    id: string,
    body: PutStockCountLinesBody,
    idempotencyKey: string,
  ): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.put_lines',
          key: idempotencyKey,
          body: { id, body, organizationId: scope.organizationId },
        },
        async (t) => {
          const row = await this.lockCount(t, scope, id);
          if (row.status !== 'counting') {
            throw conflict(
              'invalid_transition',
              `This count cannot do that now: it is ${STOCK_COUNT_STATUS_LABEL[row.status]}.`,
            );
          }
          const lines = await this.loadLines(t, scope, id);
          const byId = new Map(lines.map((line, index) => [line.id, { line, number: index + 1 }]));
          const updates: {
            lineId: string;
            itemId: string;
            tracking: CountLineRow['tracking'];
            serialNos: string[];
            countedQuantity: string;
            number: number;
          }[] = [];
          for (const input of body.lines) {
            const found = byId.get(input.lineId);
            if (found === undefined) throw badRequest('Line not found on this count.');
            const serialNos = (input.serialNos ?? []).map((serialNo) => serialNo.trim());
            if (found.line.tracking !== 'serial' && serialNos.length > 0) {
              throw badRequest(`Line ${found.number}: this item has no serial numbers.`);
            }
            if (found.line.tracking === 'serial') {
              const quantity = new Dec(input.countedQuantity);
              const unique = new Set(serialNos.map((serialNo) => serialNo.toLowerCase()));
              if (
                !quantity.isInteger() ||
                quantity.toNumber() !== serialNos.length ||
                unique.size !== serialNos.length
              ) {
                throw new UnprocessableEntityException({
                  code: 'serials_required',
                  message: `Line ${found.number}: enter one serial number for each unit counted.`,
                });
              }
            }
            updates.push({
              lineId: input.lineId,
              itemId: found.line.itemId,
              tracking: found.line.tracking,
              serialNos,
              countedQuantity: new Dec(input.countedQuantity).toFixed(4),
              number: found.number,
            });
          }

          const requestSerials = new Set<string>();
          for (const update of updates) {
            if (update.tracking !== 'serial') continue;
            for (const serialNo of update.serialNos) {
              const key = `${update.itemId}:${serialNo.toLowerCase()}`;
              if (requestSerials.has(key)) {
                throw badRequest(`Serial ${serialNo} is entered twice in this count.`);
              }
              requestSerials.add(key);
            }
          }
          const inputLineIds = updates.map((update) => update.lineId);
          const serialItemIds = [
            ...new Set(
              updates.filter((line) => line.tracking === 'serial').map((line) => line.itemId),
            ),
          ];
          if (serialItemIds.length > 0) {
            const existing = await t
              .select({ itemId: stockCountLines.itemId, serialNo: stockCountSerials.serialNo })
              .from(stockCountSerials)
              .innerJoin(
                stockCountLines,
                and(
                  eq(stockCountLines.tenantId, stockCountSerials.tenantId),
                  eq(stockCountLines.organizationId, stockCountSerials.organizationId),
                  eq(stockCountLines.id, stockCountSerials.stockCountLineId),
                ),
              )
              .where(
                and(
                  eq(stockCountLines.tenantId, scope.tenantId),
                  eq(stockCountLines.organizationId, scope.organizationId),
                  eq(stockCountLines.stockCountId, id),
                  inArray(stockCountLines.itemId, serialItemIds),
                  notInArray(stockCountLines.id, inputLineIds),
                ),
              );
            const storedSerials = new Set(
              existing.map(
                (existingSerial) =>
                  `${existingSerial.itemId}:${existingSerial.serialNo.trim().toLowerCase()}`,
              ),
            );
            // Test new entries against the other lines' stored serials; entries in this request were already checked above.
            for (const update of updates) {
              if (update.tracking !== 'serial') continue;
              for (const serialNo of update.serialNos) {
                const key = `${update.itemId}:${serialNo.toLowerCase()}`;
                if (storedSerials.has(key)) {
                  throw badRequest(`Serial ${serialNo} is entered twice in this count.`);
                }
              }
            }
          }

          for (const update of updates) {
            await t
              .update(stockCountLines)
              .set({
                countedQuantity: update.countedQuantity,
                countedBy: actor.id,
                countedAt: now,
                updatedAt: now,
              })
              .where(
                and(
                  eq(stockCountLines.tenantId, scope.tenantId),
                  eq(stockCountLines.organizationId, scope.organizationId),
                  eq(stockCountLines.stockCountId, id),
                  eq(stockCountLines.id, update.lineId),
                ),
              );
            if (update.tracking === 'serial') {
              await t
                .delete(stockCountSerials)
                .where(
                  and(
                    eq(stockCountSerials.tenantId, scope.tenantId),
                    eq(stockCountSerials.organizationId, scope.organizationId),
                    eq(stockCountSerials.stockCountLineId, update.lineId),
                  ),
                );
              if (update.serialNos.length > 0) {
                await t.insert(stockCountSerials).values(
                  update.serialNos.map((serialNo) => ({
                    tenantId: scope.tenantId,
                    organizationId: scope.organizationId,
                    stockCountLineId: update.lineId,
                    serialNo,
                    serialId: null,
                    matchStatus: 'pending' as const,
                  })),
                );
              }
            }
          }
          return { status: 200, response: await this.toView(t, scope, id, principal) };
        },
      );
      return done.response;
    });
  }

  async submit(
    id: string,
    body: StockCountVersionBody,
    idempotencyKey: string,
  ): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.submit',
          key: idempotencyKey,
          body: { id, body, organizationId: scope.organizationId },
        },
        async (t) => {
          const row = await this.lockCount(t, scope, id, body.expectedVersion);
          this.assertTransition(row, 'submitted');
          const lines = await this.loadLines(t, scope, id);
          const missingCount = lines.filter((line) => line.countedQuantity === null).length;
          if (missingCount > 0) {
            throw badRequest(
              `Enter a count for every line before you submit (${missingCount} left).`,
            );
          }

          const itemIds = [...new Set(lines.map((line) => line.itemId))];
          const pools =
            itemIds.length === 0
              ? []
              : await t
                  .select({
                    itemId: stockItemCosts.itemId,
                    quantity: stockItemCosts.quantity,
                    valueNpr: stockItemCosts.valueNpr,
                  })
                  .from(stockItemCosts)
                  .where(
                    and(
                      eq(stockItemCosts.tenantId, scope.tenantId),
                      eq(stockItemCosts.organizationId, scope.organizationId),
                      inArray(stockItemCosts.itemId, itemIds),
                    ),
                  );
          const costByItem = new Map(pools.map((pool) => [pool.itemId, unitCostOf(pool)]));
          const balances =
            lines.length === 0
              ? []
              : await t
                  .select({
                    itemId: stockBalances.itemId,
                    locationId: stockBalances.locationId,
                    batchId: stockBalances.batchId,
                    quantity: stockBalances.quantity,
                  })
                  .from(stockBalances)
                  .where(
                    and(
                      eq(stockBalances.tenantId, scope.tenantId),
                      eq(stockBalances.organizationId, scope.organizationId),
                      eq(stockBalances.warehouseId, row.warehouseId),
                      inArray(stockBalances.itemId, itemIds),
                      inArray(stockBalances.locationId, [
                        ...new Set(lines.map((line) => line.locationId)),
                      ]),
                    ),
                  );
          const balanceByPlace = new Map(
            balances.map((balance) => [
              lineKey(balance.itemId, balance.locationId, balance.batchId),
              balance.quantity,
            ]),
          );
          const inputSerialRows =
            lines.length === 0
              ? []
              : await t
                  .select({
                    lineId: stockCountSerials.stockCountLineId,
                    serialNo: stockCountSerials.serialNo,
                    serialId: stockCountSerials.serialId,
                    matchStatus: stockCountSerials.matchStatus,
                  })
                  .from(stockCountSerials)
                  .where(
                    and(
                      eq(stockCountSerials.tenantId, scope.tenantId),
                      eq(stockCountSerials.organizationId, scope.organizationId),
                      inArray(
                        stockCountSerials.stockCountLineId,
                        lines.map((line) => line.id),
                      ),
                    ),
                  );
          const serialRowsByLine = new Map<string, typeof inputSerialRows>();
          for (const serial of inputSerialRows) {
            serialRowsByLine.set(serial.lineId, [
              ...(serialRowsByLine.get(serial.lineId) ?? []),
              serial,
            ]);
          }
          const serialItems = [
            ...new Set(
              lines.filter((line) => line.tracking === 'serial').map((line) => line.itemId),
            ),
          ];
          const stockUnits =
            serialItems.length === 0
              ? []
              : await t
                  .select({
                    id: stockSerials.id,
                    itemId: stockSerials.itemId,
                    serialNo: stockSerials.serialNo,
                    costNpr: stockSerials.costNpr,
                    locationId: stockSerials.locationId,
                    batchId: stockSerials.batchId,
                    status: stockSerials.status,
                  })
                  .from(stockSerials)
                  .where(
                    and(
                      eq(stockSerials.tenantId, scope.tenantId),
                      eq(stockSerials.organizationId, scope.organizationId),
                      inArray(stockSerials.itemId, serialItems),
                    ),
                  );
          const knownByItemAndSerial = new Map(
            stockUnits.map((unit) => [`${unit.itemId}:${unit.serialNo.toLowerCase()}`, unit]),
          );
          const systemByPlace = new Map<string, typeof stockUnits>();
          for (const unit of stockUnits) {
            if (
              unit.locationId === null ||
              !['in_stock', 'reserved', 'quarantine'].includes(unit.status)
            ) {
              continue;
            }
            const key = lineKey(unit.itemId, unit.locationId, unit.batchId);
            systemByPlace.set(key, [...(systemByPlace.get(key) ?? []), unit]);
          }

          const varianceLines: {
            systemQuantity: string;
            varianceQuantity: string;
            varianceValueNpr: string;
          }[] = [];
          for (const line of lines) {
            const countedQuantity = line.countedQuantity!;
            const unitCostNpr = costByItem.get(line.itemId) ?? '0.00';
            let systemQuantity: string;
            let variance: { quantity: string; valueNpr: string };
            if (line.tracking === 'serial') {
              const units =
                systemByPlace.get(lineKey(line.itemId, line.locationId, line.batchId)) ?? [];
              const matched = matchSerials(
                (serialRowsByLine.get(line.id) ?? []).map((serial) => serial.serialNo),
                units,
              );
              systemQuantity = String(units.length);
              variance = computeLineVariance({
                tracking: 'serial',
                systemQuantity,
                countedQuantity,
                unitCostNpr,
                missingCostsNpr: matched.missing.map(
                  (missing) =>
                    units.find((unit) => unit.id === missing.serialId)?.costNpr ?? '0.00',
                ),
                unexpectedCount: matched.unexpected.length,
              });
              const entries = serialRowsByLine.get(line.id) ?? [];
              const matchedIds = new Map(
                matched.matched.map((serial) => [serial.serialNo.toLowerCase(), serial.serialId]),
              );
              for (const entry of entries) {
                const lower = entry.serialNo.toLowerCase();
                const matchedId = matchedIds.get(lower);
                const known = knownByItemAndSerial.get(`${line.itemId}:${lower}`);
                await t
                  .update(stockCountSerials)
                  .set({
                    matchStatus: matchedId === undefined ? 'unexpected' : 'matched',
                    serialId: matchedId ?? known?.id ?? null,
                  })
                  .where(
                    and(
                      eq(stockCountSerials.tenantId, scope.tenantId),
                      eq(stockCountSerials.organizationId, scope.organizationId),
                      eq(stockCountSerials.stockCountLineId, line.id),
                      eq(stockCountSerials.serialNo, entry.serialNo),
                    ),
                  );
              }
              if (matched.missing.length > 0) {
                await t.insert(stockCountSerials).values(
                  matched.missing.map((serial) => ({
                    tenantId: scope.tenantId,
                    organizationId: scope.organizationId,
                    stockCountLineId: line.id,
                    serialNo: serial.serialNo,
                    serialId: serial.serialId,
                    matchStatus: 'missing' as const,
                  })),
                );
              }
            } else {
              systemQuantity =
                balanceByPlace.get(lineKey(line.itemId, line.locationId, line.batchId)) ?? '0.0000';
              variance = computeLineVariance({
                tracking: line.tracking,
                systemQuantity,
                countedQuantity,
                unitCostNpr,
                missingCostsNpr: [],
                unexpectedCount: 0,
              });
            }
            await t
              .update(stockCountLines)
              .set({
                systemQuantity,
                varianceQuantity: variance.quantity,
                varianceValueNpr: variance.valueNpr,
                updatedAt: now,
              })
              .where(
                and(
                  eq(stockCountLines.tenantId, scope.tenantId),
                  eq(stockCountLines.organizationId, scope.organizationId),
                  eq(stockCountLines.stockCountId, id),
                  eq(stockCountLines.id, line.id),
                ),
              );
            varianceLines.push({
              systemQuantity,
              varianceQuantity: variance.quantity,
              varianceValueNpr: variance.valueNpr,
            });
          }

          const metric = countVariance(varianceLines);
          await t
            .update(stockCounts)
            .set({
              status: 'submitted',
              submittedAt: now,
              submittedBy: actor.id,
              version: row.version + 1,
              updatedAt: now,
            })
            .where(
              and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)),
            );
          await this.audit.record(t, {
            action: 'inventory.count.submitted',
            entityType: STOCK_COUNT_AUDIT_ENTITY,
            entityId: id,
            after: { status: 'submitted', number: row.number },
            meta: { variance: metric },
          });
          return { status: 200, response: await this.toView(t, scope, id, principal) };
        },
      );
      return done.response;
    });
  }

  async review(
    id: string,
    body: StockCountVersionBody,
    idempotencyKey: string,
  ): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.review',
          key: idempotencyKey,
          body: { id, body, organizationId: scope.organizationId },
        },
        async (t) => {
          const row = await this.lockCount(t, scope, id, body.expectedVersion);
          if (row.status !== 'submitted') {
            throw conflict(
              'invalid_transition',
              `This count cannot do that now: it is ${STOCK_COUNT_STATUS_LABEL[row.status]}.`,
            );
          }
          const lines = await this.loadLines(t, scope, id);
          const counters = [
            ...new Set(lines.map((line) => line.countedBy).filter((userId) => userId !== null)),
          ];
          if (counters.length === 1 && counters[0] === actor.id) {
            throw new ForbiddenException({
              code: 'forbidden',
              reason: 'separation_of_duties',
              message: 'Someone other than the only counter must review this count.',
            });
          }

          const serialRows =
            lines.length === 0
              ? []
              : await t
                  .select({
                    lineId: stockCountSerials.stockCountLineId,
                    serialNo: stockCountSerials.serialNo,
                    serialId: stockCountSerials.serialId,
                    matchStatus: stockCountSerials.matchStatus,
                  })
                  .from(stockCountSerials)
                  .where(
                    and(
                      eq(stockCountSerials.tenantId, scope.tenantId),
                      eq(stockCountSerials.organizationId, scope.organizationId),
                      inArray(
                        stockCountSerials.stockCountLineId,
                        lines.map((line) => line.id),
                      ),
                    ),
                  );
          const serialsByLine = new Map<string, typeof serialRows>();
          for (const serial of serialRows) {
            serialsByLine.set(serial.lineId, [...(serialsByLine.get(serial.lineId) ?? []), serial]);
          }
          const varianceLines = lines.filter((line) => {
            const hasQuantityVariance =
              line.varianceQuantity !== null && !new Dec(line.varianceQuantity).isZero();
            const hasSerialVariance =
              line.tracking === 'serial' &&
              (serialsByLine.get(line.id) ?? []).some(
                (serial) => serial.matchStatus === 'missing' || serial.matchStatus === 'unexpected',
              );
            return hasQuantityVariance || hasSerialVariance;
          });

          if (varianceLines.length === 0) {
            await t
              .update(stockCounts)
              .set({
                status: 'closed',
                reviewedAt: now,
                reviewedBy: actor.id,
                closedAt: now,
                version: row.version + 1,
                updatedAt: now,
              })
              .where(
                and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)),
              );
            await this.audit.record(t, {
              action: 'inventory.count.reviewed',
              entityType: STOCK_COUNT_AUDIT_ENTITY,
              entityId: id,
              after: { status: 'closed', number: row.number },
            });
            await this.audit.record(t, {
              action: 'inventory.count.closed',
              entityType: STOCK_COUNT_AUDIT_ENTITY,
              entityId: id,
              after: { status: 'closed', number: row.number },
            });
            return { status: 200, response: await this.toView(t, scope, id, principal) };
          }

          const docs = await this.documents.listForOwner(scope, STOCK_COUNT_OWNER_TYPE, id, t);
          const documentIds = [...new Set(docs.map((document) => document.documentId))];
          await assertNotInfected(t, scope, documentIds);
          const versionsByDocument = new Map<string, DocumentVersionDto[]>();
          for (const document of docs) {
            versionsByDocument.set(document.documentId, [
              ...(versionsByDocument.get(document.documentId) ?? []),
              document,
            ]);
          }
          const clean = [...versionsByDocument.values()]
            .map((versions) => newestNonRejected(versions))
            .filter((version): version is DocumentVersionDto => version?.status === 'clean');
          if (clean.length === 0) {
            throw new UnprocessableEntityException({
              code: 'evidence_required',
              message:
                'Attach the signed count sheet, and wait until it has been checked, before you review a count with differences.',
            });
          }

          const knownUnexpected = serialRows.filter(
            (serial) => serial.matchStatus === 'unexpected' && serial.serialId !== null,
          );
          if (knownUnexpected.length > 0) {
            const statuses = await t
              .select({ id: stockSerials.id, status: stockSerials.status })
              .from(stockSerials)
              .where(
                and(
                  eq(stockSerials.tenantId, scope.tenantId),
                  eq(stockSerials.organizationId, scope.organizationId),
                  inArray(stockSerials.id, [
                    ...new Set(knownUnexpected.map((serial) => serial.serialId!)),
                  ]),
                ),
              );
            const statusById = new Map(statuses.map((serial) => [serial.id, serial.status]));
            for (const serial of knownUnexpected) {
              const status = statusById.get(serial.serialId!);
              if (status !== undefined && status !== 'removed') {
                const line = lines.find((candidate) => candidate.id === serial.lineId)!;
                throw conflict(
                  'serial_not_available',
                  `Serial ${serial.serialNo} of ${line.itemCode} is recorded elsewhere. Move or correct it, then review again.`,
                );
              }
            }
          }

          const itemIds = [...new Set(lines.map((line) => line.itemId))];
          const pools =
            itemIds.length === 0
              ? []
              : await t
                  .select({
                    itemId: stockItemCosts.itemId,
                    quantity: stockItemCosts.quantity,
                    valueNpr: stockItemCosts.valueNpr,
                  })
                  .from(stockItemCosts)
                  .where(
                    and(
                      eq(stockItemCosts.tenantId, scope.tenantId),
                      eq(stockItemCosts.organizationId, scope.organizationId),
                      inArray(stockItemCosts.itemId, itemIds),
                    ),
                  );
          const poolByItem = new Map(pools.map((pool) => [pool.itemId, pool]));
          const adjustmentLines: StockAdjustmentLineBody[] = [];
          for (const line of lines) {
            const lineSerials = serialsByLine.get(line.id) ?? [];
            const batch = line.batchId === null ? {} : { batchId: line.batchId };
            if (line.tracking !== 'serial') {
              const quantity = new Dec(line.varianceQuantity ?? '0');
              if (quantity.isZero()) continue;
              adjustmentLines.push({
                itemId: line.itemId,
                locationId: line.locationId,
                ...batch,
                quantityDelta: quantity.toFixed(4),
                ...(quantity.isPositive()
                  ? { unitValueNpr: unitCostOf(poolByItem.get(line.itemId) ?? null) }
                  : {}),
              });
              continue;
            }
            const missing = lineSerials.filter((serial) => serial.matchStatus === 'missing');
            if (missing.length > 0) {
              adjustmentLines.push({
                itemId: line.itemId,
                locationId: line.locationId,
                ...batch,
                quantityDelta: String(-missing.length),
                serialNos: missing.map((serial) => serial.serialNo),
              });
            }
            const unexpected = lineSerials.filter((serial) => serial.matchStatus === 'unexpected');
            if (unexpected.length > 0) {
              adjustmentLines.push({
                itemId: line.itemId,
                locationId: line.locationId,
                ...batch,
                quantityDelta: String(unexpected.length),
                unitValueNpr: unitCostOf(poolByItem.get(line.itemId) ?? null),
                serialNos: unexpected.map((serial) => serial.serialNo),
              });
            }
          }

          const { id: adjustmentId } = await this.adjustments.createFromSource(t, scope, actor, {
            source: 'count',
            sourceId: id,
            reasonCode: 'count_variance',
            warehouseId: row.warehouseId,
            note: `Stock count ${row.number}`,
            occurredOn: kathmanduDateString(row.submittedAt!),
            evidenceDocumentIds: clean.map((document) => document.documentId),
            sodUserIds: counters,
            lines: adjustmentLines,
            submit: true,
          });
          await t
            .update(stockCounts)
            .set({
              status: 'adjusting',
              adjustmentId,
              reviewedAt: now,
              reviewedBy: actor.id,
              version: row.version + 1,
              updatedAt: now,
            })
            .where(
              and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)),
            );
          await this.audit.record(t, {
            action: 'inventory.count.reviewed',
            entityType: STOCK_COUNT_AUDIT_ENTITY,
            entityId: id,
            after: { status: 'adjusting', number: row.number },
            meta: { adjustmentId },
          });
          return { status: 200, response: await this.toView(t, scope, id, principal) };
        },
      );
      return done.response;
    });
  }

  async cancel(
    id: string,
    body: StockCountVersionBody,
    idempotencyKey: string,
  ): Promise<StockCountView> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'inventory.count.cancel',
          key: idempotencyKey,
          body: { id, body, organizationId: scope.organizationId },
        },
        async (t) => {
          const row = await this.lockCount(t, scope, id, body.expectedVersion);
          this.assertTransition(row, 'cancelled');
          await t
            .update(stockCounts)
            .set({
              status: 'cancelled',
              cancelledAt: now,
              version: row.version + 1,
              updatedAt: now,
            })
            .where(
              and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)),
            );
          await this.audit.record(t, {
            action: 'inventory.count.cancelled',
            entityType: STOCK_COUNT_AUDIT_ENTITY,
            entityId: id,
            after: { status: 'cancelled', number: row.number },
          });
          return { status: 200, response: await this.toView(t, scope, id, principal) };
        },
      );
      return done.response;
    });
  }

  async onAdjustmentDecided(
    tx: DbTransaction,
    scope: TxScope,
    adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
  ): Promise<void> {
    if (adjustment.sourceId === null) return;
    const [row] = await tx
      .select()
      .from(stockCounts)
      .where(
        and(
          eq(stockCounts.tenantId, scope.tenantId),
          this.countOrganizationKey(scope, adjustment.sourceId),
        ),
      )
      .for('update');
    if (row === undefined || row.status !== 'adjusting' || row.adjustmentId !== adjustment.id) {
      return;
    }
    const now = this.clock();
    await tx
      .update(stockCounts)
      .set({
        status: 'closed',
        closedAt: now,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(
        and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, row.id)),
      );
    await this.audit.record(tx, {
      action: 'inventory.count.closed',
      entityType: STOCK_COUNT_AUDIT_ENTITY,
      entityId: row.id,
      after: { status: 'closed', number: row.number },
      meta: { adjustmentId: adjustment.id, adjustmentStatus: adjustment.status },
    });
  }

  private async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: CreateStockCountBody,
    principal: Principal,
  ): Promise<StockCountView> {
    const [warehouse] = await tx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          eq(warehouses.id, body.warehouseId),
        ),
      )
      .limit(1);
    if (warehouse === undefined) throw badRequest('Choose a warehouse of this company.');

    if (body.scope.kind === 'locations') {
      const found = await tx
        .select({ id: warehouseLocations.id })
        .from(warehouseLocations)
        .where(
          and(
            eq(warehouseLocations.tenantId, scope.tenantId),
            eq(warehouseLocations.organizationId, scope.organizationId),
            eq(warehouseLocations.warehouseId, body.warehouseId),
            inArray(warehouseLocations.id, body.scope.locationIds),
            inArray(warehouseLocations.kind, COUNTABLE_LOCATION_KINDS),
          ),
        );
      const foundIds = new Set(found.map((row) => row.id));
      for (const locationId of body.scope.locationIds) {
        if (!foundIds.has(locationId))
          throw badRequest(`Location ${locationId} is not in this warehouse.`);
      }
    }
    if (body.scope.kind === 'categories') {
      const found = await tx
        .select({ id: catalogCategories.id })
        .from(catalogCategories)
        .where(
          and(
            eq(catalogCategories.tenantId, scope.tenantId),
            inArray(catalogCategories.id, body.scope.categoryIds),
          ),
        );
      const foundIds = new Set(found.map((row) => row.id));
      if (body.scope.categoryIds.some((categoryId) => !foundIds.has(categoryId))) {
        throw badRequest('Category not found.');
      }
    }

    const [row] = await tx
      .insert(stockCounts)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        warehouseId: body.warehouseId,
        scope: body.scope,
        blind: body.blind,
        status: 'draft',
        createdBy: actor.id,
      })
      .returning({ id: stockCounts.id });
    return this.toView(tx, scope, row!.id, principal);
  }

  private countOrganizationKey(scope: TxScope, id: string) {
    return and(eq(stockCounts.organizationId, scope.organizationId), eq(stockCounts.id, id));
  }

  private async lockCount(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion?: number,
  ): Promise<CountHead> {
    const [row] = await tx
      .select()
      .from(stockCounts)
      .where(and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)))
      .for('update');
    if (row === undefined) throw notFound();
    if (expectedVersion !== undefined && expectedVersion !== row.version) {
      throw conflict('conflict', 'This count changed. Refresh and try again.');
    }
    return row;
  }

  private assertTransition(row: CountHead, to: StockCountStatus): void {
    if (!canTransitionStockCount(row.status, to)) {
      throw conflict(
        'invalid_transition',
        `This count cannot do that now: it is ${STOCK_COUNT_STATUS_LABEL[row.status]}.`,
      );
    }
  }

  private async toView(
    q: Db | DbTransaction,
    scope: TxScope,
    id: string,
    principal: Principal,
  ): Promise<StockCountView> {
    const [row] = await q
      .select({
        id: stockCounts.id,
        warehouseId: stockCounts.warehouseId,
        warehouseCode: warehouses.code,
        scope: stockCounts.scope,
        blind: stockCounts.blind,
        status: stockCounts.status,
        number: stockCounts.number,
        startedAt: stockCounts.startedAt,
        submittedAt: stockCounts.submittedAt,
        adjustmentId: stockCounts.adjustmentId,
        adjustmentNumber: stockAdjustments.number,
        version: stockCounts.version,
        createdAt: stockCounts.createdAt,
      })
      .from(stockCounts)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, stockCounts.tenantId),
          eq(warehouses.organizationId, stockCounts.organizationId),
          eq(warehouses.id, stockCounts.warehouseId),
        ),
      )
      .leftJoin(
        stockAdjustments,
        and(
          eq(stockAdjustments.tenantId, stockCounts.tenantId),
          eq(stockAdjustments.organizationId, stockCounts.organizationId),
          eq(stockAdjustments.id, stockCounts.adjustmentId),
        ),
      )
      .where(and(eq(stockCounts.tenantId, scope.tenantId), this.countOrganizationKey(scope, id)))
      .limit(1);
    if (row === undefined) throw notFound();

    const lineRows = await this.loadLines(q, scope, id);
    const serials = new Map<
      string,
      { serialNo: string; serialId: string | null; matchStatus: string }[]
    >();
    if (lineRows.length > 0) {
      const serialRows = await q
        .select({
          lineId: stockCountSerials.stockCountLineId,
          serialNo: stockCountSerials.serialNo,
          serialId: stockCountSerials.serialId,
          matchStatus: stockCountSerials.matchStatus,
        })
        .from(stockCountSerials)
        .where(
          and(
            eq(stockCountSerials.tenantId, scope.tenantId),
            eq(stockCountSerials.organizationId, scope.organizationId),
            inArray(
              stockCountSerials.stockCountLineId,
              lineRows.map((line) => line.id),
            ),
          ),
        )
        .orderBy(sql`lower(${stockCountSerials.serialNo})`, asc(stockCountSerials.serialNo));
      for (const serial of serialRows) {
        serials.set(serial.lineId, [...(serials.get(serial.lineId) ?? []), serial]);
      }
    }

    const hideSystem = row.blind && (row.status === 'draft' || row.status === 'counting');
    const liveSystem = new Map<string, string>();
    if (
      !hideSystem &&
      (row.status === 'draft' || row.status === 'counting') &&
      lineRows.length > 0
    ) {
      const balances = await q
        .select({
          itemId: stockBalances.itemId,
          locationId: stockBalances.locationId,
          batchId: stockBalances.batchId,
          quantity: stockBalances.quantity,
        })
        .from(stockBalances)
        .where(
          and(
            eq(stockBalances.tenantId, scope.tenantId),
            eq(stockBalances.organizationId, scope.organizationId),
            eq(stockBalances.warehouseId, row.warehouseId),
            inArray(stockBalances.itemId, [...new Set(lineRows.map((line) => line.itemId))]),
            inArray(stockBalances.locationId, [
              ...new Set(lineRows.map((line) => line.locationId)),
            ]),
          ),
        );
      for (const balance of balances) {
        liveSystem.set(
          lineKey(balance.itemId, balance.locationId, balance.batchId),
          balance.quantity,
        );
      }
    }

    const lines = lineRows.map((line) => {
      const lineSerials = serials.get(line.id) ?? [];
      const entered = lineSerials.filter((serial) => serial.matchStatus !== 'missing');
      const open = row.status === 'draft' || row.status === 'counting';
      const systemQuantity = open
        ? (liveSystem.get(lineKey(line.itemId, line.locationId, line.batchId)) ?? '0.0000')
        : line.systemQuantity;
      return {
        id: line.id,
        itemId: line.itemId,
        itemCode: line.itemCode,
        itemName: line.itemName,
        tracking: line.tracking,
        unitCode: line.unitCode,
        locationId: line.locationId,
        locationCode: line.locationCode,
        batchId: line.batchId,
        batchNo: line.batchNo,
        countedQuantity: line.countedQuantity,
        countedByName:
          line.countedBy === null ? null : (line.displayName ?? line.email ?? 'Unknown user'),
        serialNos: entered.map((serial) => serial.serialNo),
        ...(!hideSystem ? { systemQuantity } : {}),
        ...(!open && !hideSystem
          ? {
              varianceQuantity: line.varianceQuantity,
              ...(can(principal, 'inventory.cost.read').allowed
                ? { varianceValueNpr: line.varianceValueNpr }
                : {}),
              ...(line.tracking === 'serial'
                ? {
                    missingSerialNos: lineSerials
                      .filter((serial) => serial.matchStatus === 'missing')
                      .map((serial) => serial.serialNo),
                    unexpectedSerialNos: lineSerials
                      .filter((serial) => serial.matchStatus === 'unexpected')
                      .map((serial) => serial.serialNo),
                  }
                : {}),
            }
          : {}),
      };
    });

    const completeVariance =
      ['submitted', 'adjusting', 'closed'].includes(row.status) &&
      lines.length > 0 &&
      lineRows.every(
        (line) =>
          line.systemQuantity !== null &&
          line.varianceQuantity !== null &&
          line.varianceValueNpr !== null,
      );
    const variance = completeVariance
      ? countVariance(
          lineRows.map((line) => ({
            systemQuantity: line.systemQuantity!,
            varianceQuantity: line.varianceQuantity!,
            varianceValueNpr: line.varianceValueNpr!,
          })),
        )
      : null;

    const versions = await this.documents.listForOwner(scope, STOCK_COUNT_OWNER_TYPE, id, q);
    const byDocument = new Map<string, DocumentVersionDto[]>();
    for (const version of versions) {
      byDocument.set(version.documentId, [...(byDocument.get(version.documentId) ?? []), version]);
    }
    const files = [...byDocument.values()]
      .map((documentVersions) => newestNonRejected(documentVersions))
      .filter((version): version is DocumentVersionDto => version !== undefined)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((version) => ({
        documentId: version.documentId,
        filename: version.filename,
        scanStatus: version.status,
      }));

    const manage = can(principal, 'inventory.count.manage').allowed;
    const enter = can(principal, 'inventory.count.enter').allowed;
    const openForCounting = row.status === 'counting';
    const showValue = can(principal, 'inventory.cost.read').allowed;
    return {
      id: row.id,
      number: row.number,
      warehouseCode: row.warehouseCode,
      scopeKind: row.scope.kind,
      blind: row.blind,
      status: row.status,
      lineCount: lineRows.length,
      countedLineCount: lineRows.filter((line) => line.countedQuantity !== null).length,
      startedAt: row.startedAt?.toISOString() ?? null,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      warehouseId: row.warehouseId,
      scope: row.scope,
      adjustmentId: row.adjustmentId,
      adjustmentNumber: row.adjustmentNumber,
      version: row.version,
      variance:
        variance === null
          ? null
          : {
              quantity: variance.quantity,
              ...(showValue ? { valueNpr: variance.valueNpr } : {}),
              percent: variance.percent,
            },
      files,
      lines,
      can: {
        start: row.status === 'draft' && manage,
        enter: openForCounting && enter,
        submit: openForCounting && enter,
        review: row.status === 'submitted' && manage,
        cancel: (row.status === 'draft' || openForCounting) && manage,
        attach: (openForCounting || row.status === 'submitted') && (enter || manage),
      },
    };
  }

  private async loadLines(
    q: Db | DbTransaction,
    scope: TxScope,
    countId: string,
  ): Promise<CountLineRow[]> {
    return q
      .select({
        id: stockCountLines.id,
        itemId: stockCountLines.itemId,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        tracking: catalogItems.tracking,
        unitCode: salesUnits.code,
        locationId: stockCountLines.locationId,
        locationCode: warehouseLocations.code,
        batchId: stockCountLines.batchId,
        batchNo: stockBatches.batchNo,
        countedQuantity: stockCountLines.countedQuantity,
        countedBy: stockCountLines.countedBy,
        displayName: users.displayName,
        email: users.email,
        systemQuantity: stockCountLines.systemQuantity,
        varianceQuantity: stockCountLines.varianceQuantity,
        varianceValueNpr: stockCountLines.varianceValueNpr,
      })
      .from(stockCountLines)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, stockCountLines.tenantId),
          eq(catalogItems.id, stockCountLines.itemId),
        ),
      )
      .innerJoin(
        salesUnits,
        and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
      )
      .innerJoin(
        warehouseLocations,
        and(
          eq(warehouseLocations.tenantId, stockCountLines.tenantId),
          eq(warehouseLocations.organizationId, stockCountLines.organizationId),
          eq(warehouseLocations.id, stockCountLines.locationId),
        ),
      )
      .leftJoin(
        stockBatches,
        and(
          eq(stockBatches.tenantId, stockCountLines.tenantId),
          eq(stockBatches.organizationId, stockCountLines.organizationId),
          eq(stockBatches.id, stockCountLines.batchId),
        ),
      )
      .leftJoin(
        users,
        and(eq(users.tenantId, stockCountLines.tenantId), eq(users.id, stockCountLines.countedBy)),
      )
      .where(
        and(
          eq(stockCountLines.tenantId, scope.tenantId),
          eq(stockCountLines.organizationId, scope.organizationId),
          eq(stockCountLines.stockCountId, countId),
        ),
      )
      .orderBy(
        asc(warehouseLocations.code),
        asc(catalogItems.code),
        asc(stockBatches.batchNo),
        asc(stockCountLines.id),
      );
  }
}
