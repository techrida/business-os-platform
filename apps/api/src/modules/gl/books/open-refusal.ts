import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { BooksView } from '../engine/journal-builder';
import type { GlBooksErrorCode } from './gl-books.errors';

export interface OpenRefusal {
  code: GlBooksErrorCode;
  message: string;
  details?: Record<string, string>;
}

export async function openRefusal(
  tx: DbTransaction,
  scope: TxScope,
  books: BooksView,
  goLiveRunId?: string,
): Promise<OpenRefusal | null> {
  throw new Error('not implemented');
}
