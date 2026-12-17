import type {
  ActivateAssetBody,
  AssetListQuery,
  AssetSourceSearchQuery,
  AssignAssetBody,
  CreateAssetBody,
  FixedAssetDetailDto,
  FixedAssetDto,
  UpdateAssetBody,
} from '@bos/contracts';
import {
  assetAssignments,
  assetClasses,
  costCenters,
  departments,
  documents,
  employees,
  fixedAssets,
  glAccountLinks,
  projects,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receiptSerials,
  receipts,
  users,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import { Dec, parseMoney } from '@bos/money-rules';
import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx, READ_ONLY, type TxScope } from '../../platform/db/tx';
import type { DbTransaction } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { AssetsCaller } from './assets.caller';
import {
  BILL_STATUSES_FOR_ASSETS,
  FIXED_ASSET_SERIES,
  LIVE_EMPLOYEE_STATUSES,
  escapeLike,
  missingLinkPurposes,
  lockedFieldsChanged,
  netBookValue,
  numberingInstant,
  sourceCapacity,
} from './assets.rules';
function sourcesOptional(r: {
  serialNo: string | null;
  location: string | null;
  costCenterId: string | null;
  projectId: string | null;
  purchaseOrderLineId: string | null;
  receiptLineId: string | null;
  receiptSerialId: string | null;
  vendorBillLineId: string | null;
  openingAccumulated: string;
}) {
  return {
    serialNo: r.serialNo ?? undefined,
    location: r.location ?? undefined,
    costCenterId: r.costCenterId ?? undefined,
    projectId: r.projectId ?? undefined,
    purchaseOrderLineId: r.purchaseOrderLineId ?? undefined,
    receiptLineId: r.receiptLineId ?? undefined,
    receiptSerialId: r.receiptSerialId ?? undefined,
    vendorBillLineId: r.vendorBillLineId ?? undefined,
    openingAccumulated: r.openingAccumulated,
  };
}
export const ASSET_ERROR_CODES = {
  asset_class_name_taken: 409,
  ASSET_SOURCE_TAKEN: 409,
  ASSET_COST_LOCKED: 409,
  ASSET_CLASS_LINKS_MISSING: 409,
  ASSET_HOLDER_INVALID: 422,
  unprocessable: 422,
  invalid_transition: 409,
  conflict: 409,
} as const;
export type AssetErrorCode = keyof typeof ASSET_ERROR_CODES;
export class AssetError extends HttpException {
  constructor(code: AssetErrorCode, message?: string, details?: Record<string, string>) {
    super({ code, message: message ?? code, ...details }, ASSET_ERROR_CODES[code]);
  }
}
@Injectable()
export class AssetsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AssetsCaller,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
  ) {}
  async list(query: AssetListQuery): Promise<{ items: FixedAssetDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => this.listInside(tx, scope, query, query.limit ?? 25, query.offset ?? 0),
      READ_ONLY,
    );
  }
  async export(query: AssetListQuery): Promise<FixedAssetDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const result = await this.listInside(tx, scope, query, 10000, 0);
        await this.audit.record(tx, {
          action: 'asset.register.exported',
          entityType: 'fixed_assets',
          entityId: scope.organizationId,
          meta: { rows: String(result.items.length) },
        });
        return result.items;
      },
      { statementTimeoutMs: 30000 },
    );
  }
  private async listInside(
    tx: DbTransaction,
    scope: TxScope,
    query: AssetListQuery,
    limit: number,
    offset: number,
  ): Promise<{ items: FixedAssetDto[]; total: number }> {
    const t = fixedAssets;
    const clauses = [eq(t.tenantId, scope.tenantId), eq(t.organizationId, scope.organizationId)];
    if (query.status) clauses.push(eq(t.status, query.status));
    if (query.assetClassId) clauses.push(eq(t.assetClassId, query.assetClassId));
    if (query.q && query.q.length >= 2) {
      const p = `%${escapeLike(query.q)}%`;
      clauses.push(
        sql`(${t.number} ILIKE ${p} OR ${t.name} ILIKE ${p} OR ${t.serialNo} ILIKE ${p})`,
      );
    }
    if (query.holderKind || query.holderId) {
      const kind = query.holderKind;
      const holder = query.holderId;
      clauses.push(
        sql`EXISTS (SELECT 1 FROM app.asset_assignments aa WHERE aa.tenant_id=${scope.tenantId} AND aa.organization_id=${scope.organizationId} AND aa.asset_id=${t.id} AND aa.to_date IS NULL ${kind ? sql`AND aa.holder_kind=${kind}` : sql``} ${holder ? sql`AND aa.holder_id=${holder}` : sql``})`,
      );
    }
    const rows = await tx
      .select({
        asset: t,
        assetClassName: assetClasses.name,
        assetClassIsExample: assetClasses.isExample,
      })
      .from(t)
      .innerJoin(
        assetClasses,
        and(
          eq(t.tenantId, assetClasses.tenantId),
          eq(t.organizationId, assetClasses.organizationId),
          eq(t.assetClassId, assetClasses.id),
        ),
      )
      .where(and(...clauses))
      .orderBy(desc(t.createdAt), desc(t.id))
      .limit(limit)
      .offset(offset);
    const [{ total } = { total: 0 }] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(t)
      .where(and(...clauses));
    const assetIds = rows.map((x) => x.asset.id);
    const opens = assetIds.length
      ? await tx
          .select()
          .from(assetAssignments)
          .where(
            and(
              eq(assetAssignments.tenantId, scope.tenantId),
              eq(assetAssignments.organizationId, scope.organizationId),
              inArray(assetAssignments.assetId, assetIds),
              sql`${assetAssignments.toDate} IS NULL`,
            ),
          )
      : [];
    const names = await this.holderNames(tx, scope, opens);
    const items = rows.map(({ asset: r, assetClassName, assetClassIsExample }) => {
      const open = opens.find((x) => x.assetId === r.id);
      return this.toDto(
        r,
        assetClassName,
        assetClassIsExample,
        open ? (names.get(open.id) ?? 'Unknown') : null,
      );
    });
    return { items, total };
  }
  async searchSources(query: AssetSourceSearchQuery) {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const pattern = `%${escapeLike(query.q)}%`;
        const serialRows = await tx
          .select({
            serialId: receiptSerials.id,
            serialNo: receiptSerials.serialNo,
            receiptLineId: receiptLines.id,
            poLineId: receiptLines.poLineId,
            description: purchaseOrderLines.description,
            documentNumber: receipts.number,
          })
          .from(receiptSerials)
          .innerJoin(
            receiptLines,
            and(
              eq(receiptLines.id, receiptSerials.receiptLineId),
              eq(receiptLines.tenantId, receiptSerials.tenantId),
              eq(receiptLines.organizationId, receiptSerials.organizationId),
            ),
          )
          .innerJoin(
            receipts,
            and(
              eq(receipts.id, receiptLines.receiptId),
              eq(receipts.tenantId, receiptLines.tenantId),
              eq(receipts.organizationId, receiptLines.organizationId),
            ),
          )
          .innerJoin(
            purchaseOrderLines,
            and(
              eq(purchaseOrderLines.id, receiptLines.poLineId),
              eq(purchaseOrderLines.tenantId, receiptLines.tenantId),
              eq(purchaseOrderLines.organizationId, receiptLines.organizationId),
            ),
          )
          .where(
            and(
              eq(receiptSerials.tenantId, scope.tenantId),
              eq(receiptSerials.organizationId, scope.organizationId),
              eq(receipts.status, 'confirmed'),
              ilike(receiptSerials.serialNo, pattern),
            ),
          )
          .orderBy(asc(receiptSerials.serialNo))
          .limit(20);
        const serials = await Promise.all(
          serialRows.map(async (r) => {
            const [taken] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(fixedAssets)
              .where(
                and(
                  eq(fixedAssets.tenantId, scope.tenantId),
                  eq(fixedAssets.organizationId, scope.organizationId),
                  eq(fixedAssets.receiptSerialId, r.serialId),
                ),
              );
            return {
              kind: 'receipt_serial' as const,
              receiptSerialId: r.serialId,
              receiptLineId: r.receiptLineId,
              vendorBillLineId: null,
              purchaseOrderLineId: r.poLineId,
              serialNo: r.serialNo,
              description: r.description,
              documentNumber: r.documentNumber,
              amount: null,
              available: (taken?.count ?? 0) === 0,
            };
          }),
        );
        const billRows = await tx
          .select({ line: vendorBillLines, bill: vendorBills })
          .from(vendorBillLines)
          .innerJoin(
            vendorBills,
            and(
              eq(vendorBills.id, vendorBillLines.vendorBillId),
              eq(vendorBills.tenantId, vendorBillLines.tenantId),
              eq(vendorBills.organizationId, vendorBillLines.organizationId),
            ),
          )
          .where(
            and(
              eq(vendorBillLines.tenantId, scope.tenantId),
              eq(vendorBillLines.organizationId, scope.organizationId),
              eq(vendorBills.kind, 'bill'),
              sql`${vendorBills.status} = ANY(${BILL_STATUSES_FOR_ASSETS})`,
              sql`(${vendorBills.number} ILIKE ${pattern} OR ${vendorBillLines.description} ILIKE ${pattern})`,
            ),
          )
          .orderBy(asc(vendorBills.number), asc(vendorBillLines.lineNo))
          .limit(20);
        const bills = await Promise.all(
          billRows.map(async ({ line, bill }) => {
            const [taken] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(fixedAssets)
              .where(
                and(
                  eq(fixedAssets.tenantId, scope.tenantId),
                  eq(fixedAssets.organizationId, scope.organizationId),
                  eq(fixedAssets.vendorBillLineId, line.id),
                ),
              );
            return {
              kind: 'bill_line' as const,
              receiptSerialId: null,
              receiptLineId: line.receiptLineId,
              vendorBillLineId: line.id,
              purchaseOrderLineId: line.poLineId,
              serialNo: null,
              description: line.description,
              documentNumber: bill.number ?? '',
              amount: line.netAmount,
              available: (taken?.count ?? 0) < sourceCapacity(line.quantity),
            };
          }),
        );
        return [...serials, ...bills];
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<FixedAssetDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.getInside(tx, scope, id), READ_ONLY);
  }
  create(body: CreateAssetBody, key: string): Promise<FixedAssetDetailDto> {
    return this.command('asset.create', key, body, async (tx, scope) => {
      const [cl] = await tx
        .select()
        .from(assetClasses)
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, body.assetClassId),
            eq(assetClasses.status, 'active'),
          ),
        )
        .limit(1);
      if (!cl) throw new AssetError('unprocessable', 'Choose an active asset class');
      if (
        parseMoney(body.openingAccumulated ?? '0').lt(0) ||
        parseMoney(body.openingAccumulated ?? '0').gt(parseMoney(body.cost))
      )
        throw new BadRequestException({
          code: 'bad_request',
          message: 'Opening depreciation must be between zero and the cost',
        });
      if (body.costCenterId) {
        const [c] = await tx
          .select({ id: costCenters.id })
          .from(costCenters)
          .where(
            and(
              eq(costCenters.tenantId, scope.tenantId),
              eq(costCenters.organizationId, scope.organizationId),
              eq(costCenters.id, body.costCenterId),
              eq(costCenters.active, true),
            ),
          )
          .limit(1);
        if (!c) throw new AssetError('unprocessable', 'Choose an active cost centre');
      }
      if (body.projectId) {
        const [p] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.tenantId, scope.tenantId),
              eq(projects.organizationId, scope.organizationId),
              eq(projects.id, body.projectId),
            ),
          )
          .limit(1);
        if (!p) throw new AssetError('unprocessable', 'The project was not found');
      }
      const source = await this.resolveSources(tx, scope, body, null);
      const { number, seq, fiscalYear } = await this.numbering.issue(
        tx,
        FIXED_ASSET_SERIES,
        numberingInstant(body.acquiredOn),
      );
      const [row] = await tx
        .insert(fixedAssets)
        .values({
          ...scope,
          ...body,
          ...source,
          number,
          seq,
          fiscalYear,
          cost: body.cost,
          openingAccumulated: body.openingAccumulated ?? '0',
          location: body.location ?? null,
          costCenterId: body.costCenterId ?? null,
          projectId: body.projectId ?? null,
        })
        .returning();
      await this.audit.record(tx, {
        action: 'asset.created',
        entityType: 'fixed_assets',
        entityId: row!.id,
        after: row,
      });
      return row!.id;
    });
  }
  update(id: string, body: UpdateAssetBody, key: string): Promise<FixedAssetDetailDto> {
    return this.command('asset.update', key, { id, ...body }, async (tx, scope) => {
      const [r] = await tx
        .select()
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        )
        .for('update');
      if (!r) throw new NotFoundException();
      if (r.status === 'disposed')
        throw new AssetError('invalid_transition', 'A disposed asset cannot change');
      if (r.version !== body.expectedVersion)
        throw new AssetError('conflict', 'Someone else changed this record. Reload and try again.');
      const patch = { ...body.asset };
      if (r.status === 'active' && lockedFieldsChanged(r, patch).length)
        throw new AssetError('ASSET_COST_LOCKED', 'The cost of an active asset cannot change');
      if (patch.assetClassId && patch.assetClassId !== r.assetClassId) {
        const [cl] = await tx
          .select({ id: assetClasses.id })
          .from(assetClasses)
          .where(
            and(
              eq(assetClasses.tenantId, scope.tenantId),
              eq(assetClasses.organizationId, scope.organizationId),
              eq(assetClasses.id, patch.assetClassId),
              eq(assetClasses.status, 'active'),
            ),
          )
          .limit(1);
        if (!cl) throw new AssetError('unprocessable', 'Choose an active asset class');
      }
      if (
        [
          'purchaseOrderLineId',
          'receiptLineId',
          'receiptSerialId',
          'vendorBillLineId',
          'serialNo',
        ].some((k) => patch[k as keyof typeof patch] !== undefined)
      ) {
        const merged = {
          name: patch.name === undefined ? r.name : patch.name,
          assetClassId: patch.assetClassId === undefined ? r.assetClassId : patch.assetClassId,
          acquiredOn: patch.acquiredOn === undefined ? r.acquiredOn : patch.acquiredOn,
          cost: patch.cost === undefined ? r.cost : patch.cost,
          serialNo: patch.serialNo === undefined ? r.serialNo : patch.serialNo,
          location: patch.location === undefined ? r.location : patch.location,
          costCenterId: patch.costCenterId === undefined ? r.costCenterId : patch.costCenterId,
          projectId: patch.projectId === undefined ? r.projectId : patch.projectId,
          purchaseOrderLineId:
            patch.purchaseOrderLineId === undefined
              ? r.purchaseOrderLineId
              : patch.purchaseOrderLineId,
          receiptLineId: patch.receiptLineId === undefined ? r.receiptLineId : patch.receiptLineId,
          receiptSerialId:
            patch.receiptSerialId === undefined ? r.receiptSerialId : patch.receiptSerialId,
          vendorBillLineId:
            patch.vendorBillLineId === undefined ? r.vendorBillLineId : patch.vendorBillLineId,
          openingAccumulated:
            patch.openingAccumulated === undefined
              ? r.openingAccumulated
              : patch.openingAccumulated,
        };
        const sources = await this.resolveSources(
          tx,
          scope,
          {
            name: merged.name,
            assetClassId: merged.assetClassId,
            acquiredOn: merged.acquiredOn,
            cost: merged.cost,
            ...sourcesOptional(merged),
          },
          id,
        );
        Object.assign(patch, sources);
      }
      if (
        patch.openingAccumulated !== undefined &&
        (!parseMoney(patch.openingAccumulated).gte(0) ||
          parseMoney(patch.openingAccumulated).gt(parseMoney(patch.cost ?? r.cost)))
      )
        throw new BadRequestException({
          code: 'bad_request',
          message: 'Opening depreciation must be between zero and the cost',
        });
      if (patch.costCenterId) {
        const [c] = await tx
          .select({ id: costCenters.id })
          .from(costCenters)
          .where(
            and(
              eq(costCenters.tenantId, scope.tenantId),
              eq(costCenters.organizationId, scope.organizationId),
              eq(costCenters.id, patch.costCenterId),
              eq(costCenters.active, true),
            ),
          )
          .limit(1);
        if (!c) throw new AssetError('unprocessable', 'Choose an active cost centre');
      }
      if (patch.projectId) {
        const [p] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.tenantId, scope.tenantId),
              eq(projects.organizationId, scope.organizationId),
              eq(projects.id, patch.projectId),
            ),
          )
          .limit(1);
        if (!p) throw new AssetError('unprocessable', 'The project was not found');
      }
      const [after] = await tx
        .update(fixedAssets)
        .set({ ...patch, updatedAt: new Date(), version: r.version + 1 })
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        )
        .returning();
      await this.audit.record(tx, {
        action: 'asset.updated',
        entityType: 'fixed_assets',
        entityId: id,
        before: r,
        after,
      });
      return id;
    });
  }
  activate(id: string, body: ActivateAssetBody, key: string): Promise<FixedAssetDetailDto> {
    return this.command('asset.activate', key, { id, ...body }, async (tx, scope) => {
      const [r] = await tx
        .select()
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        )
        .for('update');
      if (!r) throw new NotFoundException();
      if (r.version !== body.expectedVersion) throw new AssetError('conflict');
      if (r.status !== 'draft')
        throw new AssetError('invalid_transition', 'Only a draft asset can be put into use');
      if (body.inServiceOn < r.acquiredOn)
        throw new BadRequestException({
          code: 'bad_request',
          message: 'The date in use cannot be before the date acquired',
        });
      const rows = await tx
        .select({ purpose: glAccountLinks.purpose })
        .from(glAccountLinks)
        .where(
          and(
            eq(glAccountLinks.tenantId, scope.tenantId),
            eq(glAccountLinks.organizationId, scope.organizationId),
            eq(glAccountLinks.ownerType, 'asset_class'),
            eq(glAccountLinks.ownerId, r.assetClassId),
          ),
        );
      const missing = missingLinkPurposes(rows.map((x) => x.purpose));
      if (missing.length)
        throw new AssetError('ASSET_CLASS_LINKS_MISSING', 'The asset class has no accounts yet', {
          missing: missing.join(', '),
        });
      await tx
        .update(fixedAssets)
        .set({
          status: 'active',
          inServiceOn: body.inServiceOn,
          version: r.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        );
      await this.audit.record(tx, {
        action: 'asset.activated',
        entityType: 'fixed_assets',
        entityId: id,
        before: r,
        after: { ...r, status: 'active', inServiceOn: body.inServiceOn },
      });
      return id;
    });
  }
  assign(id: string, body: AssignAssetBody, key: string): Promise<FixedAssetDetailDto> {
    return this.command('asset.assign', key, { id, ...body }, async (tx, scope) => {
      const [r] = await tx
        .select()
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        )
        .for('update');
      if (!r) throw new NotFoundException();
      if (r.version !== body.expectedVersion) throw new AssetError('conflict');
      if (r.status === 'disposed') throw new AssetError('invalid_transition');
      await this.assertValidHolder(tx, scope, body);
      const [open] = await tx
        .select()
        .from(assetAssignments)
        .where(
          and(
            eq(assetAssignments.tenantId, scope.tenantId),
            eq(assetAssignments.organizationId, scope.organizationId),
            eq(assetAssignments.assetId, id),
            sql`${assetAssignments.toDate} IS NULL`,
          ),
        )
        .limit(1)
        .for('update');
      if (
        open &&
        open.holderKind === body.holderKind &&
        open.holderId === (body.holderId ?? null) &&
        open.holderLabel?.toLowerCase() === (body.holderLabel ?? '').toLowerCase()
      )
        return id;
      if (open && body.fromDate < open.fromDate)
        throw new BadRequestException({
          code: 'bad_request',
          message: 'The new holder cannot start before the current holder',
        });
      if (open)
        await tx
          .update(assetAssignments)
          .set({ toDate: body.fromDate, updatedAt: new Date() })
          .where(eq(assetAssignments.id, open.id));
      await tx.insert(assetAssignments).values({
        ...scope,
        assetId: id,
        holderKind: body.holderKind,
        holderId: body.holderId ?? null,
        holderLabel: body.holderLabel ?? null,
        fromDate: body.fromDate,
        note: body.note ?? null,
        createdBy: this.caller.current().actor.id,
      });
      await tx
        .update(fixedAssets)
        .set({ version: r.version + 1, updatedAt: new Date() })
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        );
      await this.audit.record(tx, {
        action: 'asset.assigned',
        entityType: 'fixed_assets',
        entityId: id,
        before: r,
        after: { ...r, version: r.version + 1 },
        meta: {
          holderKind: body.holderKind,
          holder: body.holderId ?? body.holderLabel ?? '',
          fromDate: body.fromDate,
        },
      });
      return id;
    });
  }
  private async assertValidHolder(
    tx: DbTransaction,
    scope: TxScope,
    body: Pick<AssignAssetBody, 'holderKind' | 'holderId' | 'holderLabel'>,
  ): Promise<void> {
    if (body.holderKind === 'location') {
      if (!body.holderLabel?.trim()) {
        throw new AssetError('ASSET_HOLDER_INVALID', 'Location holder must have a name');
      }
      return;
    }
    if (!body.holderId) {
      throw new AssetError('ASSET_HOLDER_INVALID', 'Asset holder is required');
    }
    if (body.holderKind === 'employee') {
      const [emp] = await tx
        .select({ status: employees.status })
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, scope.tenantId),
            eq(employees.organizationId, scope.organizationId),
            eq(employees.id, body.holderId),
          ),
        )
        .limit(1);
      if (!emp || !(LIVE_EMPLOYEE_STATUSES as readonly string[]).includes(emp.status)) {
        throw new AssetError(
          'ASSET_HOLDER_INVALID',
          'Asset can only be assigned to an onboarding or active employee',
        );
      }
      return;
    }
    const [dept] = await tx
      .select({ status: departments.status })
      .from(departments)
      .where(
        and(
          eq(departments.tenantId, scope.tenantId),
          eq(departments.organizationId, scope.organizationId),
          eq(departments.id, body.holderId),
        ),
      )
      .limit(1);
    if (!dept || dept.status !== 'active') {
      throw new AssetError(
        'ASSET_HOLDER_INVALID',
        'Asset can only be assigned to an active department',
      );
    }
  }
  private async resolveSources(
    tx: DbTransaction,
    scope: TxScope,
    input: CreateAssetBody,
    exceptId: string | null,
  ) {
    let receiptLineId = input.receiptLineId ?? null;
    let purchaseOrderLineId = input.purchaseOrderLineId ?? null;
    const receiptSerialId = input.receiptSerialId ?? null;
    const vendorBillLineId = input.vendorBillLineId ?? null;
    let serialNo = input.serialNo ?? null;
    if (receiptSerialId) {
      const [serial] = await tx
        .select()
        .from(receiptSerials)
        .where(
          and(
            eq(receiptSerials.tenantId, scope.tenantId),
            eq(receiptSerials.organizationId, scope.organizationId),
            eq(receiptSerials.id, receiptSerialId),
          ),
        )
        .for('update');
      if (!serial) throw new AssetError('unprocessable', 'The linked serial number was not found');
      if (receiptLineId && receiptLineId !== serial.receiptLineId)
        throw new AssetError('unprocessable', 'The linked lines do not belong together');
      receiptLineId = serial.receiptLineId;
      serialNo = input.serialNo ?? serial.serialNo;
      const [used] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.receiptSerialId, receiptSerialId),
            exceptId ? sql`${fixedAssets.id} <> ${exceptId}` : undefined,
          ),
        );
      if ((used?.count ?? 0) > 0)
        throw new AssetError('ASSET_SOURCE_TAKEN', 'This item already has a fixed asset');
    }
    if (vendorBillLineId) {
      const [found] = await tx
        .select({ line: vendorBillLines, bill: vendorBills })
        .from(vendorBillLines)
        .innerJoin(
          vendorBills,
          and(
            eq(vendorBills.id, vendorBillLines.vendorBillId),
            eq(vendorBills.tenantId, vendorBillLines.tenantId),
            eq(vendorBills.organizationId, vendorBillLines.organizationId),
          ),
        )
        .where(
          and(
            eq(vendorBillLines.tenantId, scope.tenantId),
            eq(vendorBillLines.organizationId, scope.organizationId),
            eq(vendorBillLines.id, vendorBillLineId),
          ),
        )
        .for('update');
      if (
        !found ||
        found.bill.kind !== 'bill' ||
        !BILL_STATUSES_FOR_ASSETS.includes(
          found.bill.status as (typeof BILL_STATUSES_FOR_ASSETS)[number],
        )
      )
        throw new AssetError('unprocessable', 'The linked bill line is not on an approved bill');
      if (found.line.receiptLineId) {
        if (receiptLineId && receiptLineId !== found.line.receiptLineId)
          throw new AssetError('unprocessable', 'The linked lines do not belong together');
        receiptLineId = found.line.receiptLineId;
      }
      if (found.line.poLineId) {
        if (purchaseOrderLineId && purchaseOrderLineId !== found.line.poLineId)
          throw new AssetError('unprocessable', 'The linked lines do not belong together');
        purchaseOrderLineId = found.line.poLineId;
      }
      const [used] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.vendorBillLineId, vendorBillLineId),
            exceptId ? sql`${fixedAssets.id} <> ${exceptId}` : undefined,
          ),
        );
      if ((used?.count ?? 0) >= sourceCapacity(found.line.quantity))
        throw new AssetError('ASSET_SOURCE_TAKEN', 'This item already has a fixed asset');
    }
    if (receiptLineId) {
      const [found] = await tx
        .select({ line: receiptLines, receipt: receipts })
        .from(receiptLines)
        .innerJoin(
          receipts,
          and(
            eq(receipts.id, receiptLines.receiptId),
            eq(receipts.tenantId, receiptLines.tenantId),
            eq(receipts.organizationId, receiptLines.organizationId),
          ),
        )
        .where(
          and(
            eq(receiptLines.tenantId, scope.tenantId),
            eq(receiptLines.organizationId, scope.organizationId),
            eq(receiptLines.id, receiptLineId),
          ),
        )
        .for('update');
      if (!found || found.receipt.status !== 'confirmed' || new Dec(found.line.quantity).lte(0))
        throw new AssetError(
          'unprocessable',
          'The linked receipt line is not on a confirmed receipt',
        );
      if (purchaseOrderLineId && purchaseOrderLineId !== found.line.poLineId)
        throw new AssetError('unprocessable', 'The linked lines do not belong together');
      purchaseOrderLineId = found.line.poLineId;
      const [used] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.receiptLineId, receiptLineId),
            exceptId ? sql`${fixedAssets.id} <> ${exceptId}` : undefined,
          ),
        );
      if ((used?.count ?? 0) >= sourceCapacity(found.line.quantity))
        throw new AssetError('ASSET_SOURCE_TAKEN', 'This item already has a fixed asset');
    }
    if (purchaseOrderLineId) {
      const [found] = await tx
        .select({ id: purchaseOrderLines.id })
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.tenantId, scope.tenantId),
            eq(purchaseOrderLines.organizationId, scope.organizationId),
            eq(purchaseOrderLines.id, purchaseOrderLineId),
          ),
        )
        .limit(1);
      if (!found) throw new AssetError('unprocessable', 'The linked order line was not found');
    }
    return { purchaseOrderLineId, receiptLineId, receiptSerialId, vendorBillLineId, serialNo };
  }
  private async holderNames(
    tx: DbTransaction,
    scope: TxScope,
    rows: (typeof assetAssignments.$inferSelect)[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const employeeIds = rows
      .filter((r) => r.holderKind === 'employee' && r.holderId)
      .map((r) => r.holderId!);
    const departmentIds = rows
      .filter((r) => r.holderKind === 'department' && r.holderId)
      .map((r) => r.holderId!);
    const employeeRows = employeeIds.length
      ? await tx
          .select({
            id: employees.id,
            preferredName: employees.preferredName,
            legalName: employees.legalName,
          })
          .from(employees)
          .where(
            and(
              eq(employees.tenantId, scope.tenantId),
              eq(employees.organizationId, scope.organizationId),
              inArray(employees.id, employeeIds),
            ),
          )
      : [];
    const departmentRows = departmentIds.length
      ? await tx
          .select({ id: departments.id, name: departments.name })
          .from(departments)
          .where(
            and(
              eq(departments.tenantId, scope.tenantId),
              eq(departments.organizationId, scope.organizationId),
              inArray(departments.id, departmentIds),
            ),
          )
      : [];
    for (const r of rows) {
      const label =
        r.holderKind === 'location'
          ? (r.holderLabel ?? 'Unknown')
          : r.holderKind === 'employee'
            ? (employeeRows.find(
                (x: { id: string; preferredName: string | null; legalName: string }) =>
                  x.id === r.holderId,
              )?.preferredName ??
              employeeRows.find(
                (x: { id: string; preferredName: string | null; legalName: string }) =>
                  x.id === r.holderId,
              )?.legalName ??
              'Unknown')
            : (departmentRows.find((x: { id: string; name: string }) => x.id === r.holderId)
                ?.name ?? 'Unknown');
      names.set(r.id, label);
    }
    return names;
  }
  private toDto(
    r: typeof fixedAssets.$inferSelect,
    assetClassName: string,
    assetClassIsExample: boolean,
    holderLabel: string | null,
  ): FixedAssetDto {
    return {
      id: r.id,
      number: r.number,
      seq: r.seq,
      fiscalYear: r.fiscalYear,
      name: r.name,
      assetClassId: r.assetClassId,
      acquiredOn: r.acquiredOn,
      inServiceOn: r.inServiceOn,
      cost: r.cost,
      status: r.status,
      purchaseOrderLineId: r.purchaseOrderLineId,
      receiptLineId: r.receiptLineId,
      receiptSerialId: r.receiptSerialId,
      vendorBillLineId: r.vendorBillLineId,
      serialNo: r.serialNo,
      location: r.location,
      costCenterId: r.costCenterId,
      projectId: r.projectId,
      openingAccumulated: r.openingAccumulated,
      disposedOn: r.disposedOn,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      assetClassName,
      assetClassIsExample,
      accumulatedNpr: r.openingAccumulated,
      netBookValueNpr: netBookValue(r.cost, r.openingAccumulated),
      holderLabel,
    };
  }
  private command(
    command: string,
    key: string,
    body: unknown,
    fn: (tx: DbTransaction, scope: TxScope) => Promise<string>,
  ): Promise<FixedAssetDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(tx, { command, key, body }, async (t) => ({
        status: 200,
        response: await fn(t, scope),
      }));
      return this.getInside(tx, scope, result.response);
    });
  }
  private async getInside(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<FixedAssetDetailDto> {
    const [row] = await tx
      .select({
        asset: fixedAssets,
        className: assetClasses.name,
        isExample: assetClasses.isExample,
      })
      .from(fixedAssets)
      .innerJoin(
        assetClasses,
        and(
          eq(fixedAssets.assetClassId, assetClasses.id),
          eq(fixedAssets.tenantId, assetClasses.tenantId),
          eq(fixedAssets.organizationId, assetClasses.organizationId),
        ),
      )
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.id, id),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException();
    const history: (typeof assetAssignments.$inferSelect)[] = await tx
      .select()
      .from(assetAssignments)
      .where(
        and(
          eq(assetAssignments.tenantId, scope.tenantId),
          eq(assetAssignments.organizationId, scope.organizationId),
          eq(assetAssignments.assetId, id),
        ),
      )
      .orderBy(desc(assetAssignments.fromDate), desc(assetAssignments.createdAt));
    const holderNames = await this.holderNames(tx, scope, history);
    const assignmentDtos = await Promise.all(
      history.map(async (h: typeof assetAssignments.$inferSelect) => {
        const [u] = await tx
          .select({ displayName: users.displayName })
          .from(users)
          .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, h.createdBy)))
          .limit(1);
        return {
          id: h.id,
          assetId: h.assetId,
          holderKind: h.holderKind,
          holderId: h.holderId,
          holderLabel: h.holderLabel,
          fromDate: h.fromDate,
          toDate: h.toDate,
          note: h.note,
          createdBy: h.createdBy,
          createdAt: h.createdAt.toISOString(),
          updatedAt: h.updatedAt.toISOString(),
          holderName: holderNames.get(h.id) ?? 'Unknown',
          createdByName: u?.displayName ?? 'Unknown',
        };
      }),
    );
    const docRows = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, scope.tenantId),
          eq(documents.organizationId, scope.organizationId),
          eq(documents.ownerType, 'fixed_asset'),
          eq(documents.ownerId, id),
          sql`${documents.removedAt} IS NULL`,
        ),
      )
      .orderBy(asc(documents.createdAt));
    const asset = row.asset;
    let poId: string | null = null,
      poNumber: string | null = null,
      receiptId: string | null = null,
      receiptNumber: string | null = null,
      billId: string | null = null,
      billNumber: string | null = null;
    let poLineId = asset.purchaseOrderLineId;
    if (!poLineId && asset.receiptLineId) {
      const [line] = await tx
        .select({ poLineId: receiptLines.poLineId })
        .from(receiptLines)
        .where(
          and(
            eq(receiptLines.tenantId, scope.tenantId),
            eq(receiptLines.organizationId, scope.organizationId),
            eq(receiptLines.id, asset.receiptLineId),
          ),
        )
        .limit(1);
      poLineId = line?.poLineId ?? null;
      const [rec] = await tx
        .select({ id: receipts.id, number: receipts.number })
        .from(receiptLines)
        .innerJoin(
          receipts,
          and(
            eq(receipts.id, receiptLines.receiptId),
            eq(receipts.tenantId, receiptLines.tenantId),
            eq(receipts.organizationId, receiptLines.organizationId),
          ),
        )
        .where(
          and(
            eq(receiptLines.tenantId, scope.tenantId),
            eq(receiptLines.organizationId, scope.organizationId),
            eq(receiptLines.id, asset.receiptLineId),
          ),
        )
        .limit(1);
      receiptId = rec?.id ?? null;
      receiptNumber = rec?.number ?? null;
    }
    if (poLineId) {
      const [line] = await tx
        .select({ purchaseOrderId: purchaseOrderLines.purchaseOrderId })
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.tenantId, scope.tenantId),
            eq(purchaseOrderLines.organizationId, scope.organizationId),
            eq(purchaseOrderLines.id, poLineId),
          ),
        )
        .limit(1);
      poId = line?.purchaseOrderId ?? null;
      if (poId) {
        const [o] = await tx
          .select({ number: purchaseOrders.number })
          .from(purchaseOrders)
          .where(
            and(
              eq(purchaseOrders.tenantId, scope.tenantId),
              eq(purchaseOrders.organizationId, scope.organizationId),
              eq(purchaseOrders.id, poId),
            ),
          )
          .limit(1);
        poNumber = o?.number ?? null;
      }
    }
    if (asset.vendorBillLineId) {
      const [line] = await tx
        .select({ vendorBillId: vendorBillLines.vendorBillId })
        .from(vendorBillLines)
        .where(
          and(
            eq(vendorBillLines.tenantId, scope.tenantId),
            eq(vendorBillLines.organizationId, scope.organizationId),
            eq(vendorBillLines.id, asset.vendorBillLineId),
          ),
        )
        .limit(1);
      billId = line?.vendorBillId ?? null;
      if (billId) {
        const [bill] = await tx
          .select({ number: vendorBills.number })
          .from(vendorBills)
          .where(
            and(
              eq(vendorBills.tenantId, scope.tenantId),
              eq(vendorBills.organizationId, scope.organizationId),
              eq(vendorBills.id, billId),
            ),
          )
          .limit(1);
        billNumber = bill?.number ?? null;
      }
    }
    return {
      ...this.toDto(
        asset,
        row.className,
        row.isExample,
        history.find((h: typeof assetAssignments.$inferSelect) => h.toDate === null)
          ? (holderNames.get(
              history.find((h: typeof assetAssignments.$inferSelect) => h.toDate === null)!.id,
            ) ?? null)
          : null,
      ),
      assignments: assignmentDtos,
      documentIds: docRows.map((d: { id: string }) => d.id),
      source: {
        purchaseOrderId: poId,
        purchaseOrderNumber: poNumber,
        receiptId,
        receiptNumber,
        vendorBillId: billId,
        vendorBillNumber: billNumber,
      },
    };
  }
}
