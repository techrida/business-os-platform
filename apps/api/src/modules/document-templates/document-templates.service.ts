// The template library (unit C11, US-121, decision card CD3 option b): an entity's quotation and contract templates,
// each one of the coded layouts with ordered, titled, hideable text blocks and merge fields. draft -> published ->
// retired; a published template never changes (document_templates_guard, 0865) and one published quotation template
// is the entity's default, the one every quotation prints (R-64). Every rule lives here; the controllers only route.
// Routes keyed by an id find the row in the caller's entity first (404) and only then read the body (R-78).
import {
  BODYLESS_BLOCK_KEYS,
  BUILT_IN_QUOTATION_TEMPLATE_ID,
  COMMERCIAL_ERROR_CODES,
  type ContractType,
  ContractTypeSchema,
  type CreateDocumentTemplateBody,
  type DocumentTemplateDto,
  type DocumentTemplateType,
  DocumentLayoutSchema,
  MERGE_FIELDS,
  MERGE_FIELD_LABELS,
  type ListDocumentTemplatesQuery,
  type MergeFieldList,
  type PreviewDocumentTemplateBody,
  QUOTATION_TEMPLATE_BLOCK_KEYS,
  TemplateActionBodySchema,
  type TemplateBlock,
  TemplateBlockSchema,
  type TemplateSnapshot,
  UpdateDocumentTemplateBodySchema,
  mergeFieldList,
  unknownMergeFields,
} from '@bos/contracts';
import { documentTemplates, users } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import {
  type Actor,
  type DbTransaction,
  READ_ONLY,
  requestTx,
  type TxScope,
  withTx,
} from '../../platform/db/tx';
import { SettingsService } from '../../platform/settings/settings.service';
import { buildDocumentStyleSnapshot } from '../quotations/render/issuer';
import { renderQuotationHtml } from '../quotations/render/quotation-html';
import { sampleQuotationView } from '../quotations/render/sample-view';
import { parseOr400 } from '../approvals/approvals.controller';
import { clausesFromTemplate } from '../contracts/contract-clauses';
import { renderContractHtml } from '../contracts/render/contract-html';
import {
  defaultTemplateRow,
  type DocumentTemplateRow,
  signatureBlockOf,
  snapshotFromRow,
  templateRow,
} from './template-read';
import { TEMPLATE_CLOCK, TEMPLATE_PREVIEW_PDF, type TemplatePdf } from './template-preview';

const AUDIT_ENTITY = 'document_templates';
const STALE_MESSAGE = 'This record was changed by someone else; reload it and try again';
const QUOTATION_BLOCK_KEYS: ReadonlySet<string> = new Set(QUOTATION_TEMPLATE_BLOCK_KEYS);
const BlockListSchema = z.array(TemplateBlockSchema);

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Template not found' });
const notDraft = () =>
  new ConflictException({
    code: 'template_not_draft',
    message: COMMERCIAL_ERROR_CODES.template_not_draft.message,
  });
const notPublished = () =>
  new ConflictException({
    code: 'template_not_published',
    message: COMMERCIAL_ERROR_CODES.template_not_published.message,
  });
const previewUnavailable = () =>
  new ServiceUnavailableException({
    code: 'template_preview_unavailable',
    message: COMMERCIAL_ERROR_CODES.template_preview_unavailable.message,
  });

/** The user id of a user actor, else null (a system actor has no app.users row). */
const userIdOf = (actor: Actor): string | null => (actor.kind === 'user' ? actor.id : null);

@Injectable()
export class DocumentTemplatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    @Inject(TEMPLATE_PREVIEW_PDF) private readonly pdf: TemplatePdf | null,
    @Optional() @Inject(TEMPLATE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The entity's published default template of this type, as a DTO, or null. */
  async defaultTemplate(
    tx: DbTransaction,
    scope: TxScope,
    documentType: DocumentTemplateType,
    contractType: ContractType | null,
  ): Promise<DocumentTemplateDto | null> {
    const row = await defaultTemplateRow(tx, scope, documentType, contractType);
    return row === undefined ? null : this.toDto(tx, row);
  }

  /** The template as a snapshot taken now; 404 when it is not one of this entity's. */
  async snapshotOf(
    tx: DbTransaction,
    scope: TxScope,
    templateId: string,
  ): Promise<TemplateSnapshot> {
    const row = await templateRow(tx, scope, templateId);
    if (row === undefined) throw notFound();
    return snapshotFromRow(row, this.clock());
  }

  /** Staff only. A caller without templates.manage sees published and retired templates, never drafts. */
  async list(query: ListDocumentTemplatesQuery): Promise<DocumentTemplateDto[]> {
    this.assertActiveStaff();
    const manager = this.isManager();
    const { scope, actor } = requestTx();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where: SQL[] = [
          eq(documentTemplates.tenantId, scope.tenantId),
          eq(documentTemplates.organizationId, scope.organizationId),
        ];
        if (query.documentType !== undefined) {
          where.push(eq(documentTemplates.documentType, query.documentType));
        }
        if (query.contractType !== undefined) {
          where.push(eq(documentTemplates.contractType, query.contractType));
        }
        if (query.status !== undefined) where.push(eq(documentTemplates.status, query.status));
        if (!manager) where.push(ne(documentTemplates.status, 'draft'));
        const rows = await tx
          .select()
          .from(documentTemplates)
          .where(and(...where))
          .orderBy(
            asc(documentTemplates.documentType),
            desc(documentTemplates.isDefault),
            asc(documentTemplates.name),
          );
        return this.toDtos(tx, rows);
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<DocumentTemplateDto> {
    this.assertActiveStaff();
    const manager = this.isManager();
    const { scope, actor } = requestTx();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await templateRow(tx, scope, id);
        if (row === undefined || (row.status === 'draft' && !manager)) throw notFound();
        return this.toDto(tx, row);
      },
      READ_ONLY,
    );
  }

  async create(body: CreateDocumentTemplateBody): Promise<DocumentTemplateDto> {
    this.authz.assert('templates.manage');
    this.checkBlocks(body.documentType, body.blocks);
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      if (body.copiedFromId !== undefined) {
        if ((await templateRow(tx, scope, body.copiedFromId)) === undefined) throw notFound();
      }
      const [row] = await tx
        .insert(documentTemplates)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          documentType: body.documentType,
          contractType: body.contractType,
          name: body.name,
          layout: body.layout,
          blocks: body.blocks,
          signatureBlock: body.signatureBlock,
          copiedFromId: body.copiedFromId ?? null,
          createdBy: userIdOf(actor),
        })
        .returning();
      const created = row!;
      await this.audit.record(tx, {
        action: 'document_template.created',
        entityType: AUDIT_ENTITY,
        entityId: created.id,
        after: {
          name: created.name,
          documentType: created.documentType,
          contractType: created.contractType,
        },
      });
      return this.toDto(tx, created);
    });
  }

  async update(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    this.authz.assert('templates.manage');
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(UpdateDocumentTemplateBodySchema, rawBody);
      if (row.status !== 'draft') throw notDraft();
      this.checkBlocks(row.documentType, body.blocks);
      const updated = await updateVersioned(tx, documentTemplates, id, body.expectedVersion, {
        name: body.name,
        layout: body.layout,
        blocks: body.blocks,
        signatureBlock: body.signatureBlock,
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'document_template.updated',
        entityType: AUDIT_ENTITY,
        entityId: id,
        before: { name: row.name, layout: row.layout },
        after: { name: updated.name, layout: updated.layout },
      });
      return this.toDto(tx, updated);
    });
  }

  async publish(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    this.authz.assert('templates.manage');
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(TemplateActionBodySchema, rawBody);
      if (row.status !== 'draft') throw notDraft();
      // Checked again: the draft may have been saved before the field catalogue changed.
      this.checkBlocks(row.documentType, BlockListSchema.parse(row.blocks));
      const now = this.clock();
      const updated = await updateVersioned(tx, documentTemplates, id, body.expectedVersion, {
        status: 'published',
        publishedAt: now,
        publishedBy: userIdOf(actor),
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'document_template.published',
        entityType: AUDIT_ENTITY,
        entityId: id,
      });
      return this.toDto(tx, updated);
    });
  }

  async setDefault(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    this.authz.assert('templates.manage');
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(TemplateActionBodySchema, rawBody);
      if (row.status !== 'published') throw notPublished();
      if (row.isDefault) return this.toDto(tx, row);
      const now = this.clock();
      const previous = await defaultTemplateRow(
        tx,
        scope,
        row.documentType,
        row.contractType === null ? null : ContractTypeSchema.parse(row.contractType),
      );
      // Cleared first: the partial unique index refuses two defaults even for a moment. The guard lets a published
      // row change only is_default, version and updated_at here.
      if (previous !== undefined) {
        await tx
          .update(documentTemplates)
          .set({ isDefault: false, updatedAt: now, version: sql`${documentTemplates.version} + 1` })
          .where(
            and(
              eq(documentTemplates.tenantId, scope.tenantId),
              eq(documentTemplates.organizationId, scope.organizationId),
              eq(documentTemplates.id, previous.id),
            ),
          );
      }
      const updated = await updateVersioned(tx, documentTemplates, id, body.expectedVersion, {
        isDefault: true,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'document_template.default_set',
        entityType: AUDIT_ENTITY,
        entityId: id,
        before: { defaultId: previous?.id ?? null },
      });
      return this.toDto(tx, updated);
    });
  }

  async retire(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    this.authz.assert('templates.manage');
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(TemplateActionBodySchema, rawBody);
      if (row.status !== 'published') throw notPublished();
      if (row.isDefault) {
        throw new ConflictException({
          code: 'template_is_default',
          message: COMMERCIAL_ERROR_CODES.template_is_default.message,
        });
      }
      const now = this.clock();
      const updated = await updateVersioned(tx, documentTemplates, id, body.expectedVersion, {
        status: 'retired',
        retiredAt: now,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'document_template.retired',
        entityType: AUDIT_ENTITY,
        entityId: id,
      });
      return this.toDto(tx, updated);
    });
  }

  async confirmWording(id: string, rawBody: unknown): Promise<DocumentTemplateDto> {
    this.authz.assert('contract.sign');
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(TemplateActionBodySchema, rawBody);
      if (row.documentType !== 'contract') {
        throw new BadRequestException({
          code: 'not_a_contract_template',
          message: COMMERCIAL_ERROR_CODES.not_a_contract_template.message,
        });
      }
      if (row.status !== 'published') throw notPublished();
      if (row.wordingConfirmedAt !== null) return this.toDto(tx, row);
      if (actor.kind !== 'user') {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'Only a signed-in person can confirm contract wording.',
          reason: 'no_permission',
        });
      }
      const now = this.clock();
      const updated = await updateVersioned(tx, documentTemplates, id, body.expectedVersion, {
        wordingConfirmedAt: now,
        wordingConfirmedBy: actor.id,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'document_template.wording_confirmed',
        entityType: AUDIT_ENTITY,
        entityId: id,
        meta: { contractType: row.contractType },
      });
      return this.toDto(tx, updated);
    });
  }

  async discard(id: string, rawBody: unknown): Promise<void> {
    this.authz.assert('templates.manage');
    const { scope, actor } = requestTx();
    await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.locked(tx, scope, id);
      const body = parseOr400(TemplateActionBodySchema, rawBody);
      if (row.status !== 'draft') throw notDraft();
      if (row.version !== body.expectedVersion) throw new ConflictException(STALE_MESSAGE);
      // The audit row first, so its entity id still resolves to a row when it is written.
      await this.audit.record(tx, {
        action: 'document_template.discarded',
        entityType: AUDIT_ENTITY,
        entityId: id,
        before: { name: row.name },
      });
      await tx
        .delete(documentTemplates)
        .where(
          and(
            eq(documentTemplates.tenantId, scope.tenantId),
            eq(documentTemplates.organizationId, scope.organizationId),
            eq(documentTemplates.id, id),
          ),
        );
    });
  }

  fields(documentType: DocumentTemplateType): MergeFieldList {
    return mergeFieldList(documentType);
  }

  /**
   * The template drawn as a PDF. A quotation template is drawn on the sample quotation with the entity's style, profile
   * and number system but no uploaded logo; a contract template is drawn with each merge field's sample value and a
   * "Sample" mark. 503 without a PDF service and when it fails.
   */
  async preview(body: PreviewDocumentTemplateBody): Promise<Buffer> {
    this.authz.assert('templates.manage');
    this.checkBlocks(body.documentType, body.blocks);
    if (this.pdf === null) throw previewUnavailable();
    const { scope } = requestTx();
    const now = this.clock();
    if (body.documentType === 'contract') {
      try {
        return await this.pdf.htmlToPdf(contractPreviewHtml(body, now));
      } catch {
        throw previewUnavailable();
      }
    }
    try {
      const snapshot = await buildDocumentStyleSnapshot(this.settings, scope, now);
      const html = renderQuotationHtml(sampleQuotationView(), {
        snapshot,
        template: {
          templateId: BUILT_IN_QUOTATION_TEMPLATE_ID,
          name: 'Preview',
          layout: body.layout,
          blocks: body.blocks,
          signatureBlock: body.signatureBlock,
          takenAt: now.toISOString(),
        },
      });
      return await this.pdf.htmlToPdf(html);
    } catch {
      throw previewUnavailable();
    }
  }

  /** 400 for a field the type may not use; for a quotation also an unknown block key or a body on a fixed block. */
  private checkBlocks(documentType: DocumentTemplateType, blocks: readonly TemplateBlock[]): void {
    const unknown = [...new Set(blocks.flatMap((b) => unknownMergeFields(b.body, documentType)))];
    if (unknown.length > 0) {
      throw new BadRequestException({
        code: 'unknown_merge_field',
        message: COMMERCIAL_ERROR_CODES.unknown_merge_field.message,
        details: { fields: unknown.join(',') },
      });
    }
    if (documentType !== 'quotation') return;
    const bad = blocks.some(
      (b) =>
        !QUOTATION_BLOCK_KEYS.has(b.key) ||
        (BODYLESS_BLOCK_KEYS.has(b.key) && b.body.trim() !== ''),
    );
    if (bad) {
      throw new BadRequestException({
        code: 'validation_failed',
        message:
          'blocks: a quotation template uses only the quotation block keys, and the items, totals and signature blocks have no body',
        details: { field: 'blocks' },
      });
    }
  }

  /** The row, locked for this transaction; 404 when it is not one of this entity's. */
  private async locked(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<DocumentTemplateRow> {
    const [row] = await tx
      .select()
      .from(documentTemplates)
      .where(
        and(
          eq(documentTemplates.tenantId, scope.tenantId),
          eq(documentTemplates.organizationId, scope.organizationId),
          eq(documentTemplates.id, id),
        ),
      )
      .for('update');
    if (row === undefined) throw notFound();
    return row;
  }

  private isManager(): boolean {
    return can(principal(), 'templates.manage').allowed;
  }

  /** Staff only: a portal caller, or a staff user who is not active, is refused before anything is read. */
  private assertActiveStaff(): void {
    const caller = principal();
    if (caller.orgKind !== 'staff' || caller.status !== 'active') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: caller.status === 'active' ? 'no_permission' : 'inactive_user',
      });
    }
  }

  private async toDto(tx: DbTransaction, row: DocumentTemplateRow): Promise<DocumentTemplateDto> {
    const [dto] = await this.toDtos(tx, [row]);
    return dto!;
  }

  /** One read of the publishers' and confirmers' names for the whole page. */
  private async toDtos(
    tx: DbTransaction,
    rows: readonly DocumentTemplateRow[],
  ): Promise<DocumentTemplateDto[]> {
    const ids = [
      ...new Set(
        rows.flatMap((r) => [r.publishedBy, r.wordingConfirmedBy]).filter((id) => id !== null),
      ),
    ];
    const names = new Map<string, string | null>();
    if (ids.length > 0) {
      const found = await tx
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(and(eq(users.tenantId, rows[0]!.tenantId), inArray(users.id, ids)));
      for (const u of found) names.set(u.id, u.displayName);
    }
    const nameOf = (id: string | null) => (id === null ? null : (names.get(id) ?? null));
    return rows.map((row) => ({
      id: row.id,
      documentType: row.documentType,
      contractType: row.contractType === null ? null : ContractTypeSchema.parse(row.contractType),
      name: row.name,
      status: row.status,
      layout: DocumentLayoutSchema.parse(row.layout),
      blocks: BlockListSchema.parse(row.blocks),
      signatureBlock: signatureBlockOf(row.signatureBlock),
      isDefault: row.isDefault,
      copiedFromId: row.copiedFromId,
      publishedAt: row.publishedAt?.toISOString() ?? null,
      publishedByName: nameOf(row.publishedBy),
      retiredAt: row.retiredAt?.toISOString() ?? null,
      wordingConfirmedAt: row.wordingConfirmedAt?.toISOString() ?? null,
      wordingConfirmedByName: nameOf(row.wordingConfirmedBy),
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }
}

/** A contract template drawn with each merge field's sample value. */
function contractPreviewHtml(body: PreviewDocumentTemplateBody, now: Date): string {
  const values = Object.fromEntries(
    MERGE_FIELDS.contract.map((k) => [k, MERGE_FIELD_LABELS[k]?.sample ?? '']),
  );
  const clauses = clausesFromTemplate(
    {
      templateId: '00000000-0000-0000-0000-000000000000',
      name: 'Preview',
      layout: body.layout,
      blocks: body.blocks,
      signatureBlock: body.signatureBlock,
      takenAt: now.toISOString(),
    },
    values,
  );
  return renderContractHtml({
    number: values['contract.number'] ?? '',
    title: values['contract.title'] ?? '',
    versionNo: 1,
    issuerLegalName: values['issuer.legal_name'] ?? '',
    customerLegalName: values['customer.legal_name'] ?? '',
    clauses,
    signature: body.signatureBlock,
    sample: true,
  });
}
