// Reads and writes of the quote request tables (0984). Every query runs on the caller's transaction and names
// tenant_id in its where() (RLS is the outer guard; the filter keeps the rule local too).
import {
  DEFAULT_ROLE_PERMISSIONS,
  ROLE_KEYS,
  type Permission,
  type QuoteRequestStatus,
  type RoleKey,
} from '@bos/contracts';
import {
  clientCatalogItems,
  clientCatalogSettings,
  parties,
  quoteRequestLines,
  quoteRequests,
  quotations,
} from '@bos/db';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { loadSellableCatalog, type SellableCatalogItem } from '../client-catalog/catalog-items';
import type {
  PortalQuoteRequestRecord,
  QuoteRequestLineRecord,
  QuoteRequestListRecord,
  QuoteRequestRowRecord,
  QuoteRequestWithLines,
  ResolvedQuoteRequestLine,
} from './quote-requests.rules';

export interface CatalogConfigRecord {
  useCustomItems: boolean;
  itemIds: string[];
}

export interface QuoteRequestStore {
  /** Active sellable items with their current NPR price: the pool the customer's visible catalog is drawn from. */
  listSellableCatalog(tx: DbTransaction, scope: TxScope): Promise<SellableCatalogItem[]>;
  loadCatalogConfig(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<CatalogConfigRecord>;
  insertRequest(
    tx: DbTransaction,
    scope: TxScope,
    input: {
      customerId: string;
      requestNumber: string;
      notes: string | null;
      currencyCode: string;
      requestedByUserId: string;
      now: Date;
    },
  ): Promise<QuoteRequestRowRecord>;
  insertLines(
    tx: DbTransaction,
    scope: TxScope,
    quoteRequestId: string,
    lines: readonly ResolvedQuoteRequestLine[],
  ): Promise<QuoteRequestLineRecord[]>;
  listPortalRequests(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<PortalQuoteRequestRecord[]>;
  listRequests(tx: DbTransaction, scope: TxScope): Promise<QuoteRequestListRecord[]>;
  getRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<QuoteRequestWithLines | undefined>;
  lockRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<QuoteRequestRowRecord | undefined>;
  updateStatus(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    status: QuoteRequestStatus,
    convertedQuotationId: string | null,
    now: Date,
  ): Promise<void>;
  /** Replace the editable fields of an open request. */
  updateRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    input: { notes: string | null; now: Date },
  ): Promise<QuoteRequestRowRecord>;
  /** Remove every line of a request before the new set is inserted. */
  deleteLines(tx: DbTransaction, scope: TxScope, quoteRequestId: string): Promise<void>;
  /** The customer's owner in the acting entity, when set and active; null otherwise. */
  customerOwnerUserId(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<string | null>;
  /** Roles whose base grants in the tenant carry `permission`. */
  rolesGranting(tx: DbTransaction, scope: TxScope, permission: Permission): Promise<RoleKey[]>;
  /** The customer of a quotation in the acting entity, null when it has none, undefined when not found. */
  quotationCustomer(
    tx: DbTransaction,
    scope: TxScope,
    quotationId: string,
  ): Promise<string | null | undefined>;
}

export const QUOTE_REQUEST_STORE = Symbol('QUOTE_REQUEST_STORE');

const lineColumns = {
  id: quoteRequestLines.id,
  lineOrder: quoteRequestLines.lineOrder,
  catalogItemId: quoteRequestLines.catalogItemId,
  itemName: quoteRequestLines.itemName,
  quantity: quoteRequestLines.quantity,
  unitPrice: quoteRequestLines.unitPrice,
  notes: quoteRequestLines.notes,
};

@Injectable()
export class DrizzleQuoteRequestStore implements QuoteRequestStore {
  async listSellableCatalog(tx: DbTransaction, scope: TxScope): Promise<SellableCatalogItem[]> {
    return loadSellableCatalog(tx, scope);
  }

  async loadCatalogConfig(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<CatalogConfigRecord> {
    const [settings] = await tx
      .select({ useCustomItems: clientCatalogSettings.useCustomItems })
      .from(clientCatalogSettings)
      .where(
        and(
          eq(clientCatalogSettings.tenantId, scope.tenantId),
          eq(clientCatalogSettings.customerId, customerId),
        ),
      )
      .limit(1);
    const useCustomItems = settings?.useCustomItems ?? false;
    const rows = await tx
      .select({ catalogItemId: clientCatalogItems.catalogItemId })
      .from(clientCatalogItems)
      .where(
        useCustomItems
          ? and(
              eq(clientCatalogItems.tenantId, scope.tenantId),
              eq(clientCatalogItems.customerId, customerId),
            )
          : and(
              eq(clientCatalogItems.tenantId, scope.tenantId),
              isNull(clientCatalogItems.customerId),
            ),
      );
    return { useCustomItems, itemIds: rows.map((row) => row.catalogItemId) };
  }

  async insertRequest(
    tx: DbTransaction,
    scope: TxScope,
    input: {
      customerId: string;
      requestNumber: string;
      notes: string | null;
      currencyCode: string;
      requestedByUserId: string;
      now: Date;
    },
  ): Promise<QuoteRequestRowRecord> {
    const [row] = await tx
      .insert(quoteRequests)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        customerId: input.customerId,
        requestNumber: input.requestNumber,
        status: 'requested',
        notes: input.notes,
        currencyCode: input.currencyCode,
        requestedByUserId: input.requestedByUserId,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();
    return row!;
  }

  async insertLines(
    tx: DbTransaction,
    scope: TxScope,
    quoteRequestId: string,
    lines: readonly ResolvedQuoteRequestLine[],
  ): Promise<QuoteRequestLineRecord[]> {
    if (lines.length === 0) return [];
    return tx
      .insert(quoteRequestLines)
      .values(
        lines.map((line) => ({
          tenantId: scope.tenantId,
          quoteRequestId,
          lineOrder: line.lineOrder,
          catalogItemId: line.catalogItemId,
          itemName: line.itemName,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          notes: line.notes,
        })),
      )
      .returning(lineColumns);
  }

  async listPortalRequests(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<PortalQuoteRequestRecord[]> {
    const requests = await tx
      .select()
      .from(quoteRequests)
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
          eq(quoteRequests.customerId, customerId),
          inArray(quoteRequests.status, ['requested', 'converted']),
        ),
      )
      .orderBy(desc(quoteRequests.createdAt), desc(quoteRequests.id));
    const lines = await this.linesFor(
      tx,
      scope,
      requests.map((request) => request.id),
    );
    return requests.map((request) => ({
      ...request,
      lines: lines.filter((line) => line.quoteRequestId === request.id),
    }));
  }

  async listRequests(tx: DbTransaction, scope: TxScope): Promise<QuoteRequestListRecord[]> {
    const lineCount = sql<number>`(select count(*)::int from app.quote_request_lines l where l.tenant_id = ${quoteRequests.tenantId} and l.quote_request_id = ${quoteRequests.id})`;
    const rows = await tx
      .select({
        request: quoteRequests,
        customerName: parties.legalName,
        lineCount,
      })
      .from(quoteRequests)
      .innerJoin(
        parties,
        and(eq(parties.tenantId, quoteRequests.tenantId), eq(parties.id, quoteRequests.customerId)),
      )
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
        ),
      )
      .orderBy(
        sql`case when ${quoteRequests.status} = 'requested' then 0 else 1 end`,
        desc(quoteRequests.createdAt),
        desc(quoteRequests.id),
      );
    return rows.map((row) => ({
      ...row.request,
      customerName: row.customerName,
      lineCount: row.lineCount,
    }));
  }

  async getRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<QuoteRequestWithLines | undefined> {
    const [row] = await tx
      .select({ request: quoteRequests, customerName: parties.legalName })
      .from(quoteRequests)
      .innerJoin(
        parties,
        and(eq(parties.tenantId, quoteRequests.tenantId), eq(parties.id, quoteRequests.customerId)),
      )
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
          eq(quoteRequests.id, id),
        ),
      )
      .limit(1);
    if (row === undefined) return undefined;
    const lines = await this.linesFor(tx, scope, [id]);
    return {
      ...row.request,
      customerName: row.customerName,
      lines,
    };
  }

  async lockRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<QuoteRequestRowRecord | undefined> {
    const [row] = await tx
      .select()
      .from(quoteRequests)
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
          eq(quoteRequests.id, id),
        ),
      )
      .for('update');
    return row === undefined ? undefined : { ...row };
  }

  async updateStatus(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    status: QuoteRequestStatus,
    convertedQuotationId: string | null,
    now: Date,
  ): Promise<void> {
    await tx
      .update(quoteRequests)
      .set({ status, convertedQuotationId, updatedAt: now })
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
          eq(quoteRequests.id, id),
        ),
      );
  }

  async updateRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    input: { notes: string | null; now: Date },
  ): Promise<QuoteRequestRowRecord> {
    const [row] = await tx
      .update(quoteRequests)
      .set({ notes: input.notes, updatedAt: input.now })
      .where(
        and(
          eq(quoteRequests.tenantId, scope.tenantId),
          eq(quoteRequests.organizationId, scope.organizationId),
          eq(quoteRequests.id, id),
        ),
      )
      .returning();
    return row!;
  }

  async deleteLines(tx: DbTransaction, scope: TxScope, quoteRequestId: string): Promise<void> {
    await tx
      .delete(quoteRequestLines)
      .where(
        and(
          eq(quoteRequestLines.tenantId, scope.tenantId),
          eq(quoteRequestLines.quoteRequestId, quoteRequestId),
        ),
      );
  }

  async customerOwnerUserId(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<string | null> {
    const result = await tx.execute<{ userId: string }>(sql`
      SELECT u.id AS "userId"
      FROM app.users u
      WHERE u.tenant_id = ${scope.tenantId}
        AND u.status = 'active'
        AND u.id = COALESCE(
          (SELECT pa.owner_user_id FROM app.party_accounts pa
            WHERE pa.tenant_id = ${scope.tenantId}
              AND pa.organization_id = ${scope.organizationId}
              AND pa.party_id = ${customerId}),
          (SELECT c.owner_user_id FROM app.customers c
            WHERE c.tenant_id = ${scope.tenantId}
              AND c.id = ${customerId})
        )
      LIMIT 1
    `);
    return result.rows[0]?.userId ?? null;
  }

  async rolesGranting(
    tx: DbTransaction,
    scope: TxScope,
    permission: Permission,
  ): Promise<RoleKey[]> {
    const result = await tx.execute<{ total: number; roles: string[] | null }>(sql`
      WITH grants AS (
        SELECT role_key, permission
        FROM app.role_permissions
        WHERE tenant_id = ${scope.tenantId}
      )
      SELECT (SELECT count(*)::int FROM grants) AS total,
             COALESCE(array_agg(DISTINCT role_key) FILTER (WHERE permission = ${permission}),
                      ARRAY[]::text[]) AS roles
      FROM grants
    `);
    const row = result.rows[0];
    const raw =
      row !== undefined && row.total > 0
        ? (row.roles ?? [])
        : Object.entries(DEFAULT_ROLE_PERMISSIONS)
            .filter(([, grants]) => grants[permission] !== undefined)
            .map(([role]) => role);
    return raw.filter((role): role is RoleKey => (ROLE_KEYS as readonly string[]).includes(role));
  }

  async quotationCustomer(
    tx: DbTransaction,
    scope: TxScope,
    quotationId: string,
  ): Promise<string | null | undefined> {
    const [row] = await tx
      .select({ customerPartyId: quotations.customerPartyId })
      .from(quotations)
      .where(
        and(
          eq(quotations.tenantId, scope.tenantId),
          eq(quotations.organizationId, scope.organizationId),
          eq(quotations.id, quotationId),
        ),
      )
      .limit(1);
    return row === undefined ? undefined : row.customerPartyId;
  }

  private async linesFor(
    tx: DbTransaction,
    scope: TxScope,
    requestIds: readonly string[],
  ): Promise<(QuoteRequestLineRecord & { quoteRequestId: string })[]> {
    if (requestIds.length === 0) return [];
    const rows = await tx
      .select({ ...lineColumns, quoteRequestId: quoteRequestLines.quoteRequestId })
      .from(quoteRequestLines)
      .where(
        and(
          eq(quoteRequestLines.tenantId, scope.tenantId),
          inArray(quoteRequestLines.quoteRequestId, [...requestIds]),
        ),
      )
      .orderBy(asc(quoteRequestLines.lineOrder), asc(quoteRequestLines.id));
    return rows;
  }
}
