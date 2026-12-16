import type { AssetClassDto, CreateAssetClassBody, UpdateAssetClassBody } from '@bos/contracts';
import { assetClasses, fixedAssets, glAccountLinks } from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx, READ_ONLY, type TxScope } from '../../platform/db/tx';
import type { DbTransaction } from '../../platform/db/tx';
import type { VersionBody } from '@bos/contracts';
import { AssetsCaller } from './assets.caller';
import { assetMethodIssue, defined, missingLinkPurposes } from './assets.rules';
import { AssetError } from './assets.service';
@Injectable()
export class AssetClassesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AssetsCaller,
    private readonly audit: AuditService,
  ) {}
  async list(): Promise<AssetClassDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(assetClasses)
          .where(
            and(
              eq(assetClasses.tenantId, scope.tenantId),
              eq(assetClasses.organizationId, scope.organizationId),
            ),
          )
          .orderBy(asc(sql`lower(${assetClasses.name})`), asc(assetClasses.id));
        return Promise.all(rows.map((r) => this.dto(tx, scope, r)));
      },
      READ_ONLY,
    );
  }
  create(body: CreateAssetClassBody, key: string): Promise<AssetClassDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const out = await withIdempotency(
        tx,
        { command: 'asset_class.create', key, body },
        async (t) => {
          try {
            const [r] = await t
              .insert(assetClasses)
              .values({
                ...scope,
                ...body,
                rateBp: body.rateBp ?? null,
                usefulLifeMonths: body.usefulLifeMonths ?? null,
              })
              .returning();
            await this.audit.record(t, {
              action: 'asset.class.created',
              entityType: 'asset_classes',
              entityId: r!.id,
              before: null,
              after: r,
            });
            return { status: 201, response: r!.id };
          } catch (e) {
            const cause = (e as { cause?: { code?: string; constraint?: string } }).cause;
            const code = (e as { code?: string }).code ?? cause?.code;
            const constraint = cause?.constraint;
            if (
              code === '23505' &&
              (!constraint || constraint === 'asset_classes_tenant_org_name_unique')
            )
              throw new AssetError(
                'asset_class_name_taken',
                'Another asset class already has this name',
              );
            throw e;
          }
        },
      );
      const [row] = await tx
        .select()
        .from(assetClasses)
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, out.response),
          ),
        );
      return this.dto(tx, scope, row!);
    });
  }
  update(id: string, body: UpdateAssetClassBody, key: string): Promise<AssetClassDto> {
    return this.change(id, body, key, 'asset_class.update', async (tx, scope) => {
      const [r] = await tx
        .select()
        .from(assetClasses)
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, id),
          ),
        )
        .for('update');
      if (!r) throw new NotFoundException();
      if (r.status === 'retired')
        throw new AssetError('invalid_transition', 'This asset class is retired');
      if (r.version !== body.expectedVersion)
        throw new AssetError('conflict', 'Someone else changed this record. Reload and try again.');
      const patch = defined(body.assetClass);
      const issue = assetMethodIssue({
        ...(patch.method !== undefined ? { method: patch.method } : { method: r.method }),
        ...(patch.rateBp !== undefined ? { rateBp: patch.rateBp } : { rateBp: r.rateBp }),
        ...(patch.usefulLifeMonths !== undefined
          ? { usefulLifeMonths: patch.usefulLifeMonths }
          : { usefulLifeMonths: r.usefulLifeMonths }),
      });
      if (issue)
        throw new (await import('@nestjs/common')).BadRequestException({
          code: 'bad_request',
          message: issue,
        });
      const changed = ['method', 'rateBp', 'usefulLifeMonths', 'residualPct'].some(
        (k) =>
          patch[k as keyof typeof patch] !== undefined &&
          patch[k as keyof typeof patch] !== r[k as keyof typeof r],
      );
      const [after] = await tx
        .update(assetClasses)
        .set({
          ...patch,
          version: r.version + 1,
          updatedAt: new Date(),
          ...(changed && !r.isExample ? { isExample: true, signoffId: null } : {}),
        })
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, id),
          ),
        )
        .returning();
      await this.audit.record(tx, {
        action: 'asset.class.updated',
        entityType: 'asset_classes',
        entityId: id,
        before: r,
        after,
      });
      return after!.id;
    });
  }
  retire(id: string, body: VersionBody, key: string): Promise<AssetClassDto> {
    return this.change(id, body, key, 'asset_class.retire', async (tx, scope) => {
      const [r] = await tx
        .select()
        .from(assetClasses)
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, id),
          ),
        )
        .for('update');
      if (!r) throw new NotFoundException();
      if (r.status === 'retired') return id;
      if (r.version !== body.expectedVersion) throw new AssetError('conflict');
      const [after] = await tx
        .update(assetClasses)
        .set({
          status: 'retired',
          retiredAt: new Date(),
          version: r.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, id),
          ),
        )
        .returning();
      await this.audit.record(tx, {
        action: 'asset.class.retired',
        entityType: 'asset_classes',
        entityId: id,
        before: r,
        after,
      });
      return after!.id;
    });
  }
  private change(
    id: string,
    body: unknown,
    key: string,
    command: string,
    fn: (tx: DbTransaction, scope: TxScope) => Promise<string>,
  ): Promise<AssetClassDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const x = await withIdempotency(tx, { command, key, body }, async (t) => ({
        status: 200,
        response: await fn(t, scope),
      }));
      const [row] = await tx
        .select()
        .from(assetClasses)
        .where(
          and(
            eq(assetClasses.tenantId, scope.tenantId),
            eq(assetClasses.organizationId, scope.organizationId),
            eq(assetClasses.id, x.response),
          ),
        );
      return this.dto(tx, scope, row!);
    });
  }
  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    r: typeof assetClasses.$inferSelect,
  ): Promise<AssetClassDto> {
    const [links] = await tx
      .select({ purposes: sql<string[]>`array_agg(${glAccountLinks.purpose})` })
      .from(glAccountLinks)
      .where(
        and(
          eq(glAccountLinks.tenantId, scope.tenantId),
          eq(glAccountLinks.organizationId, scope.organizationId),
          eq(glAccountLinks.ownerType, 'asset_class'),
          eq(glAccountLinks.ownerId, r.id),
        ),
      );
    const [counts] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(fixedAssets)
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.assetClassId, r.id),
          sql`${fixedAssets.status}<>'disposed'`,
        ),
      );
    return {
      id: r.id,
      name: r.name,
      method: r.method,
      rateBp: r.rateBp,
      usefulLifeMonths: r.usefulLifeMonths,
      residualPct: r.residualPct,
      isExample: r.isExample,
      signoffId: r.signoffId,
      status: r.status,
      retiredAt: r.retiredAt?.toISOString() ?? null,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      linked: missingLinkPurposes(links?.purposes ?? []).length === 0,
      assetCount: counts?.count ?? 0,
    };
  }
}
