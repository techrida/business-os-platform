import type {
  ContractType,
  DocumentTemplateType,
  TemplateSnapshot,
} from '@bos/contracts';
import type { documentTemplates } from '@bos/db';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export type DocumentTemplateRow = typeof documentTemplates.$inferSelect;

export async function templateRow(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
): Promise<DocumentTemplateRow | undefined> {
  void [tx, scope, id];
  throw new Error('not implemented');
}

export async function defaultTemplateRow(
  tx: DbTransaction,
  scope: TxScope,
  documentType: DocumentTemplateType,
  contractType: ContractType | null,
): Promise<DocumentTemplateRow | undefined> {
  void [tx, scope, documentType, contractType];
  throw new Error('not implemented');
}

export function snapshotFromRow(row: DocumentTemplateRow, takenAt: Date): TemplateSnapshot {
  void [row, takenAt];
  throw new Error('not implemented');
}

export async function quotationTemplateFor(
  tx: DbTransaction,
  scope: TxScope,
  takenAt: Date,
): Promise<TemplateSnapshot | null> {
  void [tx, scope, takenAt];
  throw new Error('not implemented');
}

export async function assertQuotationTemplateUsable(
  tx: DbTransaction,
  scope: TxScope,
  templateId: string,
): Promise<void> {
  void [tx, scope, templateId];
  throw new Error('not implemented');
}
