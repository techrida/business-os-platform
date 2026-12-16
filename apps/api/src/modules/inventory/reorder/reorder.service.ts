// Reorder rules and alerts: transactional rule saves, read models, and purchase request hand-off (P7 unit S36).
import type {
  CreatePurchaseRequestBody,
  ListReorderAlertsQuery,
  ListReorderRulesQuery,
  RaiseReorderPurchaseRequestBody,
  RaiseReorderPurchaseRequestResult,
  ReorderAlertView,
  ReorderRuleView,
  PutReorderRuleBody,
} from '@bos/contracts';
import {
  catalogItems,
  purchaseRequests,
  salesUnits,
  stockReorderAlerts,
  stockReorderRules,
  vendors,
  warehouses,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  STOCK_AVAILABILITY_PORT,
  type StockAvailabilityPort,
} from '../ports/stock-availability.port';
import { onOrderQuantities } from '../stock/read/on-order';
import { PurchaseRequestsService } from '../../procurement/requests/purchase-requests.service';
import { ReorderAlertWriter } from './reorder-alerts';
import { ReorderCaller } from './reorder.caller';
import { REORDER_AUDIT_RULES } from './reorder.rules';

const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
const invalidTransition = () =>
  new ConflictException({
    code: 'invalid_transition',
    message: 'This alert is closed or already has a purchase request.',
  });
const notFound = () => new NotFoundException({ code: 'not_found', message: 'Alert not found' });
const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

@Injectable()
export class ReorderService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ReorderCaller,
    private readonly audit: AuditService,
    private readonly alerts: ReorderAlertWriter,
    private readonly notify: NotifyService,
    private readonly purchaseRequests: PurchaseRequestsService,
    @Inject(STOCK_AVAILABILITY_PORT) private readonly availability: StockAvailabilityPort,
  ) {}

  async assertAlertExists(alertId: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select({ id: stockReorderAlerts.id })
          .from(stockReorderAlerts)
          .where(
            and(
              eq(stockReorderAlerts.tenantId, scope.tenantId),
              eq(stockReorderAlerts.organizationId, scope.organizationId),
              eq(stockReorderAlerts.id, alertId),
            ),
          )
          .limit(1);
        if (!row) throw notFound();
      },
      READ_ONLY,
    );
  }

  async listRules(
    query: ListReorderRulesQuery,
  ): Promise<{ rows: ReorderRuleView[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const filters: SQL[] = [
      eq(stockReorderRules.tenantId, scope.tenantId),
      eq(stockReorderRules.organizationId, scope.organizationId),
    ];
    if (query.warehouseId?.length)
      filters.push(inArray(stockReorderRules.warehouseId, query.warehouseId));
    if (query.itemId !== undefined) filters.push(eq(stockReorderRules.itemId, query.itemId));
    if (query.active !== undefined)
      filters.push(eq(stockReorderRules.active, query.active === 'true'));
    if (query.q !== undefined) {
      const pattern = likePattern(query.q);
      const match = or(ilike(catalogItems.code, pattern), ilike(catalogItems.name, pattern));
      if (match) filters.push(match);
    }
    const itemJoin = and(
      eq(catalogItems.tenantId, scope.tenantId),
      eq(catalogItems.id, stockReorderRules.itemId),
    );
    const warehouseJoin = and(
      eq(warehouses.tenantId, scope.tenantId),
      eq(warehouses.organizationId, scope.organizationId),
      eq(warehouses.id, stockReorderRules.warehouseId),
    );

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const found = await tx
          .select({
            id: stockReorderRules.id,
            itemId: stockReorderRules.itemId,
            itemCode: catalogItems.code,
            itemName: catalogItems.name,
            unitCode: salesUnits.code,
            warehouseId: stockReorderRules.warehouseId,
            warehouseCode: warehouses.code,
            minQuantity: stockReorderRules.minQuantity,
            reorderQuantity: stockReorderRules.reorderQuantity,
            preferredVendorId: stockReorderRules.preferredVendorId,
            preferredVendorName: vendors.legalName,
            active: stockReorderRules.active,
            version: stockReorderRules.version,
          })
          .from(stockReorderRules)
          .innerJoin(catalogItems, itemJoin)
          .innerJoin(
            salesUnits,
            and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.id, catalogItems.unitId)),
          )
          .innerJoin(warehouses, warehouseJoin)
          .leftJoin(
            vendors,
            and(
              eq(vendors.tenantId, scope.tenantId),
              eq(vendors.id, stockReorderRules.preferredVendorId),
            ),
          )
          .where(and(...filters))
          .orderBy(
            asc(sql`lower(${catalogItems.code})`),
            asc(sql`lower(${warehouses.code})`),
            asc(stockReorderRules.id),
          )
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ n: count() })
          .from(stockReorderRules)
          .innerJoin(catalogItems, itemJoin)
          .innerJoin(warehouses, warehouseJoin)
          .where(and(...filters));
        const onOrder = await onOrderQuantities(tx, scope, [
          ...new Set(found.map((row) => row.itemId)),
        ]);
        const availabilityByWarehouse = new Map<string, Map<string, string>>();
        for (const warehouseId of new Set(found.map((row) => row.warehouseId))) {
          const itemIds = [
            ...new Set(
              found.filter((row) => row.warehouseId === warehouseId).map((row) => row.itemId),
            ),
          ];
          const values = await this.availability.forItems(scope, itemIds, warehouseId);
          availabilityByWarehouse.set(
            warehouseId,
            new Map(values.map((value) => [value.itemId, value.available])),
          );
        }
        const rows: ReorderRuleView[] = found.map((row) => ({
          ...row,
          minQuantity: new Dec(row.minQuantity).toFixed(4),
          reorderQuantity: new Dec(row.reorderQuantity).toFixed(4),
          available: availabilityByWarehouse.get(row.warehouseId)?.get(row.itemId) ?? '0.0000',
          onOrder: onOrder.get(row.itemId) ?? '0.0000',
        }));
        return { rows, total: totalRow?.n ?? 0 };
      },
      READ_ONLY,
    );
  }

  async putRule(body: PutReorderRuleBody, idempotencyKey: string): Promise<ReorderRuleView> {
    const { scope, actor } = this.caller.current();
    let opened = 0;
    try {
      const view = await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'inventory.reorder.rule_put',
            key: idempotencyKey,
            body: { body, organizationId: scope.organizationId },
          },
          async () => {
            const [item] = await tx
              .select({ itemType: catalogItems.itemType, status: catalogItems.status })
              .from(catalogItems)
              .where(
                and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.id, body.itemId)),
              )
              .limit(1);
            if (!item || item.itemType !== 'stock' || item.status !== 'active')
              throw new UnprocessableEntityException({
                code: 'item_not_stock',
                message: 'Reorder rules are for active stock items only.',
              });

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
            if (!warehouse)
              throw new BadRequestException({
                code: 'bad_request',
                message: 'Choose a warehouse of this company.',
              });

            if (body.preferredVendorId) {
              const [vendor] = await tx
                .select({ id: vendors.id })
                .from(vendors)
                .where(
                  and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, body.preferredVendorId)),
                )
                .limit(1);
              if (!vendor)
                throw new BadRequestException({
                  code: 'bad_request',
                  message: 'Choose a vendor from the list.',
                });
            }

            const existingRows = await tx
              .select()
              .from(stockReorderRules)
              .where(
                and(
                  eq(stockReorderRules.tenantId, scope.tenantId),
                  eq(stockReorderRules.organizationId, scope.organizationId),
                  eq(stockReorderRules.itemId, body.itemId),
                  eq(stockReorderRules.warehouseId, body.warehouseId),
                ),
              )
              .limit(1)
              .for('update');
            const existing = existingRows[0];
            let ruleId: string;
            let before: unknown;
            if (body.expectedVersion === undefined) {
              if (existing)
                throw conflict(
                  'A rule for this item and warehouse already exists. Reload and edit it.',
                );
              const [created] = await tx
                .insert(stockReorderRules)
                .values({
                  tenantId: scope.tenantId,
                  organizationId: scope.organizationId,
                  itemId: body.itemId,
                  warehouseId: body.warehouseId,
                  minQuantity: body.minQuantity,
                  reorderQuantity: body.reorderQuantity,
                  preferredVendorId: body.preferredVendorId ?? null,
                  active: body.active,
                })
                .returning({ id: stockReorderRules.id });
              ruleId = created!.id;
            } else {
              if (!existing)
                throw conflict(
                  'A rule for this item and warehouse already exists. Reload and edit it.',
                );
              if (existing.version !== body.expectedVersion)
                throw conflict('This rule was changed by someone else. Reload and try again.');
              before = {
                itemId: existing.itemId,
                warehouseId: existing.warehouseId,
                minQuantity: existing.minQuantity,
                reorderQuantity: existing.reorderQuantity,
                preferredVendorId: existing.preferredVendorId,
                active: existing.active,
              };
              const [updated] = await tx
                .update(stockReorderRules)
                .set({
                  minQuantity: body.minQuantity,
                  reorderQuantity: body.reorderQuantity,
                  preferredVendorId:
                    body.preferredVendorId === undefined
                      ? existing.preferredVendorId
                      : body.preferredVendorId,
                  active: body.active,
                  version: existing.version + 1,
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(stockReorderRules.tenantId, scope.tenantId),
                    eq(stockReorderRules.organizationId, scope.organizationId),
                    eq(stockReorderRules.id, existing.id),
                  ),
                )
                .returning({ id: stockReorderRules.id });
              ruleId = updated!.id;
            }

            await this.audit.record(tx, {
              action: 'inventory.reorder.rule_saved',
              entityType: REORDER_AUDIT_RULES,
              entityId: ruleId,
              ...(before === undefined ? {} : { before }),
              after: {
                itemId: body.itemId,
                warehouseId: body.warehouseId,
                minQuantity: body.minQuantity,
                reorderQuantity: body.reorderQuantity,
                preferredVendorId:
                  body.preferredVendorId === undefined
                    ? (existing?.preferredVendorId ?? null)
                    : body.preferredVendorId,
                active: body.active,
              },
            });
            const evaluation = await this.alerts.evaluate(
              tx,
              scope,
              await this.alerts.loadStates(tx, scope, [ruleId]),
            );
            opened = evaluation.opened;
            return { status: 200, response: await this.ruleView(tx, scope, ruleId) };
          },
        );
        return done.response;
      });
      if (opened > 0) await this.notify.nudge();
      return view;
    } catch (error) {
      const pg = error as { code?: string; constraint?: string };
      if (
        pg.code === '23505' &&
        pg.constraint === 'stock_reorder_rules_tenant_org_item_warehouse_unique'
      )
        throw conflict('A rule for this item and warehouse already exists. Reload and edit it.');
      throw error;
    }
  }

  async listAlerts(
    query: ListReorderAlertsQuery,
  ): Promise<{ rows: ReorderAlertView[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const filters: SQL[] = [
      eq(stockReorderAlerts.tenantId, scope.tenantId),
      eq(stockReorderAlerts.organizationId, scope.organizationId),
      query.state === 'resolved'
        ? isNotNull(stockReorderAlerts.resolvedAt)
        : isNull(stockReorderAlerts.resolvedAt),
    ];
    if (query.warehouseId?.length)
      filters.push(inArray(stockReorderRules.warehouseId, query.warehouseId));
    const ruleJoin = and(
      eq(stockReorderRules.tenantId, scope.tenantId),
      eq(stockReorderRules.organizationId, scope.organizationId),
      eq(stockReorderRules.id, stockReorderAlerts.ruleId),
    );
    const itemJoin = and(
      eq(catalogItems.tenantId, scope.tenantId),
      eq(catalogItems.id, stockReorderRules.itemId),
    );
    const warehouseJoin = and(
      eq(warehouses.tenantId, scope.tenantId),
      eq(warehouses.organizationId, scope.organizationId),
      eq(warehouses.id, stockReorderRules.warehouseId),
    );
    const order =
      query.state === 'resolved'
        ? [desc(stockReorderAlerts.resolvedAt), desc(stockReorderAlerts.id)]
        : [asc(stockReorderAlerts.openedAt), asc(stockReorderAlerts.id)];
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const found = await tx
          .select({
            id: stockReorderAlerts.id,
            ruleId: stockReorderRules.id,
            itemId: stockReorderRules.itemId,
            itemCode: catalogItems.code,
            itemName: catalogItems.name,
            unitCode: salesUnits.code,
            warehouseId: stockReorderRules.warehouseId,
            warehouseCode: warehouses.code,
            openedAt: stockReorderAlerts.openedAt,
            availableAtOpen: stockReorderAlerts.availableAtOpen,
            minQuantity: stockReorderRules.minQuantity,
            reorderQuantity: stockReorderRules.reorderQuantity,
            preferredVendorId: stockReorderRules.preferredVendorId,
            preferredVendorName: vendors.legalName,
            purchaseRequestId: stockReorderAlerts.purchaseRequestId,
            purchaseRequestNumber: purchaseRequests.number,
            resolvedAt: stockReorderAlerts.resolvedAt,
            resolvedReason: stockReorderAlerts.resolvedReason,
          })
          .from(stockReorderAlerts)
          .innerJoin(stockReorderRules, ruleJoin)
          .innerJoin(catalogItems, itemJoin)
          .innerJoin(
            salesUnits,
            and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.id, catalogItems.unitId)),
          )
          .innerJoin(warehouses, warehouseJoin)
          .leftJoin(
            vendors,
            and(
              eq(vendors.tenantId, scope.tenantId),
              eq(vendors.id, stockReorderRules.preferredVendorId),
            ),
          )
          .leftJoin(
            purchaseRequests,
            and(
              eq(purchaseRequests.tenantId, scope.tenantId),
              eq(purchaseRequests.organizationId, scope.organizationId),
              eq(purchaseRequests.id, stockReorderAlerts.purchaseRequestId),
            ),
          )
          .where(and(...filters))
          .orderBy(...order)
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ n: count() })
          .from(stockReorderAlerts)
          .innerJoin(stockReorderRules, ruleJoin)
          .where(and(...filters));
        const itemIds = [...new Set(found.map((row) => row.itemId))];
        const onOrder = await onOrderQuantities(tx, scope, itemIds);
        const availabilityByWarehouse = new Map<string, Map<string, string>>();
        for (const warehouseId of new Set(found.map((row) => row.warehouseId))) {
          const warehouseItems = [
            ...new Set(
              found.filter((row) => row.warehouseId === warehouseId).map((row) => row.itemId),
            ),
          ];
          const values = await this.availability.forItems(scope, warehouseItems, warehouseId);
          availabilityByWarehouse.set(
            warehouseId,
            new Map(values.map((value) => [value.itemId, value.available])),
          );
        }
        const rows: ReorderAlertView[] = found.map((row) => ({
          ...row,
          openedAt: row.openedAt.toISOString(),
          availableAtOpen: new Dec(row.availableAtOpen).toFixed(4),
          available: availabilityByWarehouse.get(row.warehouseId)?.get(row.itemId) ?? '0.0000',
          minQuantity: new Dec(row.minQuantity).toFixed(4),
          reorderQuantity: new Dec(row.reorderQuantity).toFixed(4),
          onOrder: onOrder.get(row.itemId) ?? '0.0000',
          resolvedAt: row.resolvedAt?.toISOString() ?? null,
        }));
        return { rows, total: totalRow?.n ?? 0 };
      },
      READ_ONLY,
    );
  }

  async raisePurchaseRequest(
    alertId: string,
    body: RaiseReorderPurchaseRequestBody,
    idempotencyKey: string,
  ): Promise<RaiseReorderPurchaseRequestResult> {
    const { scope, actor, principal } = this.caller.current();
    if (!can(principal, 'procurement.pr.create').allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });

    const state = await withTx(this.db, scope, actor, async (tx) => {
      const [locked] = await tx
        .select({
          id: stockReorderAlerts.id,
          purchaseRequestId: stockReorderAlerts.purchaseRequestId,
          resolvedAt: stockReorderAlerts.resolvedAt,
        })
        .from(stockReorderAlerts)
        .where(
          and(
            eq(stockReorderAlerts.tenantId, scope.tenantId),
            eq(stockReorderAlerts.organizationId, scope.organizationId),
            eq(stockReorderAlerts.id, alertId),
          ),
        )
        .limit(1)
        .for('update');
      if (!locked) throw notFound();

      const [row] = await tx
        .select({
          itemId: stockReorderRules.itemId,
          itemCode: catalogItems.code,
          itemName: catalogItems.name,
          tracking: catalogItems.tracking,
          unitCode: salesUnits.code,
          warehouseId: stockReorderRules.warehouseId,
          warehouseName: warehouses.name,
          minQuantity: stockReorderRules.minQuantity,
          reorderQuantity: stockReorderRules.reorderQuantity,
          preferredVendorName: vendors.legalName,
        })
        .from(stockReorderAlerts)
        .innerJoin(
          stockReorderRules,
          and(
            eq(stockReorderRules.tenantId, scope.tenantId),
            eq(stockReorderRules.organizationId, scope.organizationId),
            eq(stockReorderRules.id, stockReorderAlerts.ruleId),
          ),
        )
        .innerJoin(
          catalogItems,
          and(
            eq(catalogItems.tenantId, scope.tenantId),
            eq(catalogItems.id, stockReorderRules.itemId),
          ),
        )
        .innerJoin(
          salesUnits,
          and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.id, catalogItems.unitId)),
        )
        .innerJoin(
          warehouses,
          and(
            eq(warehouses.tenantId, scope.tenantId),
            eq(warehouses.organizationId, scope.organizationId),
            eq(warehouses.id, stockReorderRules.warehouseId),
          ),
        )
        .leftJoin(
          vendors,
          and(
            eq(vendors.tenantId, scope.tenantId),
            eq(vendors.id, stockReorderRules.preferredVendorId),
          ),
        )
        .where(
          and(
            eq(stockReorderAlerts.tenantId, scope.tenantId),
            eq(stockReorderAlerts.organizationId, scope.organizationId),
            eq(stockReorderAlerts.id, alertId),
          ),
        )
        .limit(1);
      if (!row) throw notFound();
      return { ...row, ...locked };
    });

    if (state.purchaseRequestId)
      return this.replayLinkedRaise(scope, actor, alertId, state.purchaseRequestId, idempotencyKey);
    if (state.resolvedAt !== null) throw invalidTransition();

    const currentAvailability = await this.availability.forItems(
      scope,
      [state.itemId],
      state.warehouseId,
    );
    const available = currentAvailability[0]?.available ?? '0.0000';
    const justification =
      `Reorder alert for ${state.itemCode} ${state.itemName} in ${state.warehouseName}: ${available} available, minimum ${state.minQuantity}.` +
      (state.preferredVendorName ? ` Preferred vendor: ${state.preferredVendorName}.` : '');
    const prBody: CreatePurchaseRequestBody = {
      requestType: body.requestType,
      departmentId: body.departmentId,
      costCenterId: body.costCenterId,
      budgetCode: body.budgetCode,
      requiredBy: body.requiredBy,
      currency: body.currency,
      justification: justification.slice(0, 2000),
      isEmergency: false,
      lines: [
        {
          itemId: state.itemId,
          description: state.itemName.slice(0, 500),
          uom: state.unitCode,
          quantity: state.reorderQuantity,
          estimatedUnitPrice: body.estimatedUnitPrice,
          requiresSerials: state.tracking === 'serial',
        },
      ],
    };
    const pr = await this.purchaseRequests.create(prBody, idempotencyKey);
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency<RaiseReorderPurchaseRequestResult>(
        tx,
        {
          command: 'inventory.reorder.raise_pr',
          key: idempotencyKey,
          body: { alertId, purchaseRequestId: pr.id },
        },
        async () => {
          const updated = await tx
            .update(stockReorderAlerts)
            .set({ purchaseRequestId: pr.id })
            .where(
              and(
                eq(stockReorderAlerts.tenantId, scope.tenantId),
                eq(stockReorderAlerts.organizationId, scope.organizationId),
                eq(stockReorderAlerts.id, alertId),
                or(
                  isNull(stockReorderAlerts.purchaseRequestId),
                  eq(stockReorderAlerts.purchaseRequestId, pr.id),
                ),
              ),
            )
            .returning({ id: stockReorderAlerts.id });
          if (updated.length === 0) throw invalidTransition();
          const response = { purchaseRequestId: pr.id };
          return { status: 201, response };
        },
      );
      return done.response;
    });
  }

  private async replayLinkedRaise(
    scope: TxScope,
    actor: ReturnType<ReorderCaller['current']>['actor'],
    alertId: string,
    purchaseRequestId: string,
    idempotencyKey: string,
  ): Promise<RaiseReorderPurchaseRequestResult> {
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency<RaiseReorderPurchaseRequestResult>(
        tx,
        {
          command: 'inventory.reorder.raise_pr',
          key: idempotencyKey,
          body: { alertId, purchaseRequestId },
        },
        () => {
          throw invalidTransition();
        },
      );
      return done.response;
    });
  }

  private async ruleView(
    tx: DbTransaction,
    scope: TxScope,
    ruleId: string,
  ): Promise<ReorderRuleView> {
    const [row] = await tx
      .select({
        id: stockReorderRules.id,
        itemId: stockReorderRules.itemId,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        unitCode: salesUnits.code,
        warehouseId: stockReorderRules.warehouseId,
        warehouseCode: warehouses.code,
        minQuantity: stockReorderRules.minQuantity,
        reorderQuantity: stockReorderRules.reorderQuantity,
        preferredVendorId: stockReorderRules.preferredVendorId,
        preferredVendorName: vendors.legalName,
        active: stockReorderRules.active,
        version: stockReorderRules.version,
      })
      .from(stockReorderRules)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, scope.tenantId),
          eq(catalogItems.id, stockReorderRules.itemId),
        ),
      )
      .innerJoin(
        salesUnits,
        and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.id, catalogItems.unitId)),
      )
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          eq(warehouses.id, stockReorderRules.warehouseId),
        ),
      )
      .leftJoin(
        vendors,
        and(
          eq(vendors.tenantId, scope.tenantId),
          eq(vendors.id, stockReorderRules.preferredVendorId),
        ),
      )
      .where(
        and(
          eq(stockReorderRules.tenantId, scope.tenantId),
          eq(stockReorderRules.organizationId, scope.organizationId),
          eq(stockReorderRules.id, ruleId),
        ),
      )
      .limit(1);
    if (!row) throw new Error('Saved reorder rule disappeared inside its transaction');
    const [available] = await this.availability.forItems(scope, [row.itemId], row.warehouseId);
    const onOrder = await onOrderQuantities(tx, scope, [row.itemId]);
    return {
      ...row,
      minQuantity: new Dec(row.minQuantity).toFixed(4),
      reorderQuantity: new Dec(row.reorderQuantity).toFixed(4),
      available: available?.available ?? '0.0000',
      onOrder: onOrder.get(row.itemId) ?? '0.0000',
    };
  }
}
