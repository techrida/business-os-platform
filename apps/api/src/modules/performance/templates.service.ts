// Review templates and their versions (P7 unit H24, section 8c). A template has one draft at most, always its
// latest version; publishing freezes that version (the database guard refuses any later change), and saving a
// published template starts the next numbered draft.
import type {
  CreatePerformanceTemplateBody,
  PeopleVersionBodySchema,
  PerformanceTemplateDto,
  PerformanceTemplateSpec,
  PerformanceTemplateVersionDto,
  SavePerformanceTemplateVersionBody,
} from '@bos/contracts';
import { performanceTemplates, performanceTemplateVersions, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { pgError } from '../invoices/invoice-support';
import { PerformanceCaller } from './performance.caller';
import { validateTemplateSpec } from './performance.rules';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
type TemplateRow = typeof performanceTemplates.$inferSelect;
type VersionRow = typeof performanceTemplateVersions.$inferSelect;

const NAME_TAKEN = 'performance_templates_tenant_org_active_name_unique';

const templateNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Template not found' });

function toVersionDto(row: VersionRow): PerformanceTemplateVersionDto {
  return {
    id: row.id,
    templateId: row.templateId,
    versionNo: row.versionNo,
    spec: row.spec as PerformanceTemplateSpec,
    status: row.status,
    publishedBy: row.publishedBy,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDto(row: TemplateRow, versions: readonly VersionRow[]): PerformanceTemplateDto {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    versions: versions.map(toVersionDto),
  };
}

function assertSpec(spec: PerformanceTemplateSpec): void {
  const problems = validateTemplateSpec(spec);
  if (problems.length > 0) {
    throw new BadRequestException({ code: 'bad_request', message: problems.join(' ') });
  }
}

@Injectable()
export class PerformanceTemplatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
  ) {}

  list(): Promise<PerformanceTemplateDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const t = performanceTemplates;
        const templates = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t))
          .orderBy(sql`${t.status} = 'active' DESC`, sql`lower(${t.name})`, asc(t.id));
        if (templates.length === 0) return [];
        const v = performanceTemplateVersions;
        const versions = await tx
          .select()
          .from(v)
          .where(
            scoped(scope).where(
              v,
              inArray(
                v.templateId,
                templates.map((row) => row.id),
              ),
            ),
          )
          .orderBy(desc(v.versionNo));
        return templates.map((row) =>
          toDto(
            row,
            versions.filter((version) => version.templateId === row.id),
          ),
        );
      },
      READ_ONLY,
    );
  }

  async create(body: CreatePerformanceTemplateBody): Promise<PerformanceTemplateDto> {
    assertSpec(body.spec);
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [template] = await tx
          .insert(performanceTemplates)
          .values(scoped(scope).values({ name: body.name, createdBy: principal.userId }))
          .returning();
        await tx.insert(performanceTemplateVersions).values(
          scoped(scope).values({
            templateId: template!.id,
            versionNo: 1,
            spec: body.spec,
            status: 'draft' as const,
            createdBy: principal.userId,
          }),
        );
        return this.loadDto(tx, scope, template!.id);
      });
    } catch (error) {
      const pg = pgError(error);
      if (pg?.code === '23505' && pg.constraint === NAME_TAKEN) {
        throw new ConflictException({
          code: 'template_name_taken',
          message: 'A template with this name already exists.',
        });
      }
      throw error;
    }
  }

  async saveVersion(
    templateId: string,
    body: SavePerformanceTemplateVersionBody,
  ): Promise<PerformanceTemplateDto> {
    assertSpec(body.spec);
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.templateRow(tx, scope, templateId);
      const v = performanceTemplateVersions;
      const [latest] = await tx
        .select()
        .from(v)
        .where(scoped(scope).where(v, eq(v.templateId, templateId)))
        .orderBy(desc(v.versionNo))
        .limit(1)
        .for('update');
      if (latest === undefined) throw templateNotFound();
      if (latest.status === 'draft') {
        await tx
          .update(v)
          .set({ spec: body.spec, version: latest.version + 1, updatedAt: new Date() })
          .where(scoped(scope).where(v, eq(v.id, latest.id)));
      } else {
        await tx.insert(v).values(
          scoped(scope).values({
            templateId,
            versionNo: latest.versionNo + 1,
            spec: body.spec,
            status: 'draft' as const,
            createdBy: principal.userId,
          }),
        );
      }
      await updateVersioned(tx, performanceTemplates, templateId, body.expectedVersion, {
        updatedAt: new Date(),
      });
      return this.loadDto(tx, scope, templateId);
    });
  }

  async publish(
    templateId: string,
    versionId: string,
    body: PeopleVersionBody,
  ): Promise<PerformanceTemplateDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.templateRow(tx, scope, templateId);
      const v = performanceTemplateVersions;
      const [version] = await tx
        .select()
        .from(v)
        .where(scoped(scope).where(v, and(eq(v.id, versionId), eq(v.templateId, templateId))))
        .for('update');
      if (version === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Template version not found' });
      }
      const [highest] = await tx
        .select({ versionNo: sql<number>`max(${v.versionNo})` })
        .from(v)
        .where(scoped(scope).where(v, eq(v.templateId, templateId)));
      if (version.status === 'published' || version.versionNo !== highest?.versionNo) {
        throw new ConflictException({
          code: 'template_version_published',
          message: 'This version is already published. Save a new version instead.',
        });
      }
      const now = new Date();
      await tx
        .update(v)
        .set({
          status: 'published',
          publishedBy: principal.userId,
          publishedAt: now,
          version: version.version + 1,
          updatedAt: now,
        })
        .where(scoped(scope).where(v, eq(v.id, version.id)));
      await updateVersioned(tx, performanceTemplates, templateId, body.expectedVersion, {
        updatedAt: now,
      });
      return this.loadDto(tx, scope, templateId);
    });
  }

  async loadDto(
    tx: DbTransaction,
    scope: TxScope,
    templateId: string,
  ): Promise<PerformanceTemplateDto> {
    const row = await this.templateRow(tx, scope, templateId);
    const v = performanceTemplateVersions;
    const versions = await tx
      .select()
      .from(v)
      .where(scoped(scope).where(v, eq(v.templateId, templateId)))
      .orderBy(desc(v.versionNo));
    return toDto(row, versions);
  }

  private async templateRow(
    tx: DbTransaction,
    scope: TxScope,
    templateId: string,
  ): Promise<TemplateRow> {
    const t = performanceTemplates;
    const [row] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, templateId)));
    if (row === undefined) throw templateNotFound();
    return row;
  }
}
