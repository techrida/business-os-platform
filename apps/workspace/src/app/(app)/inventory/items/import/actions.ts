'use server';

import type { StockImportKind } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  commitStockImport,
  discardStockImport,
  stockImportFailureMessage,
} from '@/lib/api-stock-imports';
import { requireStaffSession } from '@/lib/bff';

import { IMPORT_PATH, importHref } from './_lib/import-view';

export interface StockImportActionState {
  error?: string;
}

export async function commitStockImportAction(
  id: string,
  kind: StockImportKind,
): Promise<StockImportActionState> {
  const session = await requireStaffSession(IMPORT_PATH);
  try {
    await commitStockImport(session, id);
  } catch (err) {
    return { error: stockImportFailureMessage(err) };
  }
  revalidatePath(IMPORT_PATH);
  if (kind === 'items') revalidatePath('/inventory/items');
  redirect(importHref(kind, id));
}

export async function discardStockImportAction(
  id: string,
  kind: StockImportKind,
): Promise<StockImportActionState> {
  const session = await requireStaffSession(IMPORT_PATH);
  try {
    await discardStockImport(session, id);
  } catch (err) {
    return { error: stockImportFailureMessage(err) };
  }
  revalidatePath(IMPORT_PATH);
  redirect(importHref(kind, id));
}
