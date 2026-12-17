import type { DocumentVersionDto } from '@bos/contracts';
import { catalogItems, stockSerials } from '@bos/db';
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { newestNonRejected } from '../../../platform/documents/documents.service';
import { unprocessable } from './errors';

type SerialLinkTable = PgTable & {
  tenantId: AnyPgColumn;
  organizationId: AnyPgColumn;
  serialId: AnyPgColumn;
};

export interface LineSerial {
  id: string;
  serialNo: string;
}

export async function loadLineSerials(
  tx: DbTransaction,
  scope: TxScope,
  linkTable: SerialLinkTable,
  lineIdColumn: AnyPgColumn,
  lineIds: readonly string[],
  opts?: { localeSort?: boolean },
): Promise<Map<string, LineSerial[]>> {
  const byLine = new Map<string, LineSerial[]>();
  if (lineIds.length === 0) return byLine;
  const rows = await tx
    .select({
      lineId: lineIdColumn,
      id: stockSerials.id,
      serialNo: stockSerials.serialNo,
    })
    .from(linkTable as PgTable)
    .innerJoin(
      stockSerials,
      and(
        eq(stockSerials.tenantId, scope.tenantId),
        eq(stockSerials.organizationId, scope.organizationId),
        eq(stockSerials.id, linkTable.serialId),
      ),
    )
    .where(
      and(
        eq(linkTable.tenantId, scope.tenantId),
        eq(linkTable.organizationId, scope.organizationId),
        inArray(lineIdColumn, [...lineIds]),
      ),
    )
    .orderBy(asc(stockSerials.serialNo));
  for (const row of rows) {
    const key = String(row.lineId);
    const list = byLine.get(key) ?? [];
    list.push({ id: row.id, serialNo: row.serialNo });
    byLine.set(key, list);
  }
  if (opts?.localeSort) {
    for (const list of byLine.values()) {
      list.sort((a, b) => a.serialNo.localeCompare(b.serialNo, undefined, { sensitivity: 'base' }));
    }
  }
  return byLine;
}

export interface ActiveStockItemRow {
  id: string;
  code: string;
  name: string;
  itemType: string;
  status: string;
  unitId: string;
  tracking: string;
  warrantyMonths: number | null;
}

export async function loadActiveStockItems(
  tx: DbTransaction,
  scope: TxScope,
  itemIds: readonly string[],
  notFoundItem: () => NotFoundException,
): Promise<Map<string, ActiveStockItemRow>> {
  const uniqueIds = [...new Set(itemIds)];
  const rows =
    uniqueIds.length === 0
      ? []
      : await tx
          .select({
            id: catalogItems.id,
            code: catalogItems.code,
            name: catalogItems.name,
            itemType: catalogItems.itemType,
            status: catalogItems.status,
            unitId: catalogItems.unitId,
            tracking: catalogItems.tracking,
            warrantyMonths: catalogItems.warrantyMonths,
          })
          .from(catalogItems)
          .where(
            and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, uniqueIds)),
          );
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const id of uniqueIds) {
    const item = byId.get(id);
    if (!item) throw notFoundItem();
    if (item.itemType !== 'stock') {
      throw new UnprocessableEntityException({
        code: 'item_not_stock',
        message: `${item.code} ${item.name} is not a stock item.`,
      });
    }
    if (item.status === 'retired') {
      throw new UnprocessableEntityException({
        code: 'item_retired',
        message: `${item.code} ${item.name} is retired.`,
      });
    }
  }
  return byId;
}

export function assertLineBijection(
  docLines: readonly { id: string }[],
  submittedLines: readonly { lineId: string }[],
  message = 'Choose a location for every line.',
): void {
  if (submittedLines.length !== docLines.length) throw unprocessable(message);
  const docIds = new Set(docLines.map((l) => l.id));
  const seen = new Set<string>();
  for (const line of submittedLines) {
    if (!docIds.has(line.lineId) || seen.has(line.lineId)) throw unprocessable(message);
    seen.add(line.lineId);
  }
}

export function ownerFilesFromVersions(
  versions: readonly DocumentVersionDto[],
): { documentId: string; filename: string; scanStatus: DocumentVersionDto['status'] }[] {
  const byDocument = new Map<string, DocumentVersionDto[]>();
  for (const version of versions) {
    const list = byDocument.get(version.documentId);
    if (list) list.push(version);
    else byDocument.set(version.documentId, [version]);
  }
  return [...byDocument.values()]
    .map((docVersions) => newestNonRejected(docVersions))
    .filter((version): version is DocumentVersionDto => version !== undefined)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((version) => ({
      documentId: version.documentId,
      filename: version.filename,
      scanStatus: version.status,
    }));
}
