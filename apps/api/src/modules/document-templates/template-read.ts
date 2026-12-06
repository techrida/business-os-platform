// Reads of the template library shared by DocumentTemplatesService, the quotation render job and drafting (unit C11).
// Each takes the caller's transaction and scope, so it runs under the tenant the transaction set (RLS) and filters by
// the entity as well.
import {
  type ContractType,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type DocumentTemplateType,
  type TemplateSignatureBlock,
  TemplateSignatureBlockSchema,
  type TemplateSnapshot,
  TemplateSnapshotSchema,
} from '@bos/contracts';
import { documentTemplates } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export type DocumentTemplateRow = typeof documentTemplates.$inferSelect;

const ofEntity = (scope: TxScope) =>
  and(
    eq(documentTemplates.tenantId, scope.tenantId),
    eq(documentTemplates.organizationId, scope.organizationId),
  );

export async function templateRow(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
): Promise<DocumentTemplateRow | undefined> {
  const [row] = await tx
    .select()
    .from(documentTemplates)
    .where(and(ofEntity(scope), eq(documentTemplates.id, id)))
    .limit(1);
  return row;
}

/** The entity's published default template of this type (and contract type), if it has one. */
export async function defaultTemplateRow(
  tx: DbTransaction,
  scope: TxScope,
  documentType: DocumentTemplateType,
  contractType: ContractType | null,
): Promise<DocumentTemplateRow | undefined> {
  const [row] = await tx
    .select()
    .from(documentTemplates)
    .where(
      and(
        ofEntity(scope),
        eq(documentTemplates.documentType, documentType),
        eq(documentTemplates.isDefault, true),
        eq(documentTemplates.status, 'published'),
        contractType === null
          ? isNull(documentTemplates.contractType)
          : eq(documentTemplates.contractType, contractType),
      ),
    )
    .limit(1);
  return row;
}

/**
 * The stored signature block over the defaults. The column defaults to '{}', so a row written without the block (raw
 * SQL, a seed) has none of its fields, and a strict parse of it would turn every read of that template into a 500.
 */
export function signatureBlockOf(stored: unknown): TemplateSignatureBlock {
  const fields = typeof stored === 'object' && stored !== null ? stored : {};
  return TemplateSignatureBlockSchema.parse({ ...DEFAULT_TEMPLATE_SIGNATURE_BLOCK, ...fields });
}

export function snapshotFromRow(row: DocumentTemplateRow, takenAt: Date): TemplateSnapshot {
  return TemplateSnapshotSchema.parse({
    templateId: row.id,
    name: row.name,
    layout: row.layout,
    blocks: row.blocks,
    signatureBlock: signatureBlockOf(row.signatureBlock),
    takenAt: takenAt.toISOString(),
  });
}

/**
 * The snapshot the render job freezes: the entity's default published quotation template, else null (R-64: the
 * Founder's choice, never a per-quotation pick). A version's template_id is never read here.
 */
export async function quotationTemplateFor(
  tx: DbTransaction,
  scope: TxScope,
  takenAt: Date,
): Promise<TemplateSnapshot | null> {
  const row = await defaultTemplateRow(tx, scope, 'quotation', null);
  return row === undefined ? null : snapshotFromRow(row, takenAt);
}

/** 400 template_not_published unless `templateId` is a published quotation template of this entity. */
export async function assertQuotationTemplateUsable(
  tx: DbTransaction,
  scope: TxScope,
  templateId: string,
): Promise<void> {
  const row = await templateRow(tx, scope, templateId);
  if (row?.documentType === 'quotation' && row.status === 'published') return;
  throw new BadRequestException({
    code: 'template_not_published',
    message: 'The template is not published.',
  });
}
