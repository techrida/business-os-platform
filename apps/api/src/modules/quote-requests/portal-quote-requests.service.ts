// The customer portal's quote request routes (0984). Serves the NFR "a customer sees only what we meant to
// show": only a customer principal with a party gets in (403 before any query), the catalog answers only the
// items visible to that customer, every list is limited to the caller's party, and the server snapshots each
// database item's price — a client-supplied rate is never read.
import {
  PORTAL_ROLE_KEYS,
  type CreateQuoteRequestBody,
  type PortalQuoteRequest,
  type PortalQuoteRequestCatalogItem,
  type RoleKey,
  type UpdateQuoteRequestBody,
} from '@bos/contracts';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { UserDirectory } from '../../platform/authz/user-directory';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import type { SellableCatalogItem } from '../client-catalog/catalog-items';
import { assertCustomerCaller } from '../portal/portal.caller';
import { QuoteRequestCaller } from './quote-requests.caller';
import {
  QUOTE_REQUEST_AUDIT_ENTITY,
  QUOTE_REQUEST_SERIES,
  resolveQuoteRequestLines,
  toPortalCatalogItem,
  toPortalQuoteRequest,
} from './quote-requests.rules';
import { QUOTE_REQUEST_STORE, type QuoteRequestStore } from './quote-requests.store';

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Quote request not found' });

@Injectable()
export class PortalQuoteRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(QUOTE_REQUEST_STORE) private readonly store: QuoteRequestStore,
    private readonly caller: QuoteRequestCaller,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly users: UserDirectory,
    private readonly notify: NotifyService,
  ) {}

  /** The items this customer may request: per-client override when switched on, else the organisation default. */
  catalog(): Promise<PortalQuoteRequestCatalogItem[]> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const items = await this.store.listSellableCatalog(tx, scope);
        const config = await this.store.loadCatalogConfig(tx, scope, customerId);
        const selected = new Set(config.itemIds);
        return items.filter((item) => selected.has(item.id)).map(toPortalCatalogItem);
      },
      READ_ONLY,
    );
  }

  /** The customer's submitted requests, newest first; dismissed requests are hidden from the portal. */
  list(): Promise<PortalQuoteRequest[]> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await this.store.listPortalRequests(tx, scope, customerId);
        return rows.map(toPortalQuoteRequest);
      },
      READ_ONLY,
    );
  }

  /** One of the customer's own requests, including closed ones for the read-only edit screen. */
  get(id: string): Promise<PortalQuoteRequest> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.store.getRequest(tx, scope, id);
        if (row === undefined || row.customerId !== customerId) throw notFound();
        return toPortalQuoteRequest(row);
      },
      READ_ONLY,
    );
  }

  /** 201 with the saved request. Unknown/out-of-catalogue items are refused; prices are server snapshots. */
  create(body: CreateQuoteRequestBody): Promise<PortalQuoteRequest> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const visible = await this.visibleCatalogInTx(tx, scope, customerId);
      const resolved = resolveQuoteRequestLines(body.lines, visible);
      const notes =
        body.notes === undefined || body.notes === null ? null : body.notes.trim() || null;
      const { number } = await this.numbering.issue(tx, QUOTE_REQUEST_SERIES, now);
      const row = await this.store.insertRequest(tx, scope, {
        customerId,
        requestNumber: number,
        notes,
        currencyCode: 'NPR',
        requestedByUserId: actor.id,
        now,
      });
      const lines = await this.store.insertLines(tx, scope, row.id, resolved);
      await this.audit.record(tx, {
        action: 'quote_request.created',
        entityType: QUOTE_REQUEST_AUDIT_ENTITY,
        entityId: row.id,
        after: {
          requestNumber: number,
          customerId,
          lineCount: resolved.length,
          currencyCode: row.currencyCode,
        },
      });
      const recipientIds = await this.recipientsInTx(tx, scope, customerId);
      await this.notifyStaff(tx, recipientIds, {
        title: `New quote request ${number}`,
        body: `A customer submitted a quote request with ${resolved.length} item${resolved.length === 1 ? '' : 's'}.`,
        link: `/quotations/new?quoteRequestId=${row.id}`,
        dedupeKey: `quote_request.created:${row.id}`,
      });
      return { request: toPortalQuoteRequest({ ...row, lines }), recipientIds };
    }).then(async ({ request, recipientIds }) => {
      if (recipientIds.length > 0) await this.notify.nudge();
      return request;
    });
  }

  /** 200 with the updated open request. 409 once it is converted or dismissed. */
  update(id: string, body: UpdateQuoteRequestBody): Promise<PortalQuoteRequest> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const locked = await this.store.lockRequest(tx, scope, id);
      if (locked === undefined || locked.customerId !== customerId) throw notFound();
      if (locked.status !== 'requested') {
        throw new ConflictException({
          code: 'quote_request_not_open',
          message: 'Only open quote requests can be edited.',
        });
      }
      const visible = await this.visibleCatalogInTx(tx, scope, customerId);
      const resolved = resolveQuoteRequestLines(body.lines, visible);
      const notes =
        body.notes === undefined || body.notes === null ? null : body.notes.trim() || null;
      await this.store.updateRequest(tx, scope, id, { notes, now });
      await this.store.deleteLines(tx, scope, id);
      const lines = await this.store.insertLines(tx, scope, id, resolved);
      await this.audit.record(tx, {
        action: 'quote_request.updated',
        entityType: QUOTE_REQUEST_AUDIT_ENTITY,
        entityId: id,
        before: { status: locked.status, notes: locked.notes },
        after: { status: locked.status, notes, lineCount: resolved.length },
      });
      const recipientIds = await this.recipientsInTx(tx, scope, customerId);
      await this.notifyStaff(tx, recipientIds, {
        title: `Quote request ${locked.requestNumber} updated`,
        body: `The customer updated a quote request with ${resolved.length} item${resolved.length === 1 ? '' : 's'}.`,
        link: `/quotations/new?quoteRequestId=${id}`,
        dedupeKey: `quote_request.updated:${id}:${now.getTime()}`,
      });
      return {
        request: toPortalQuoteRequest({ ...locked, notes, updatedAt: now, lines }),
        recipientIds,
      };
    }).then(async ({ request, recipientIds }) => {
      if (recipientIds.length > 0) await this.notify.nudge();
      return request;
    });
  }

  private async visibleCatalogInTx(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<Map<string, SellableCatalogItem>> {
    const items = await this.store.listSellableCatalog(tx, scope);
    const config = await this.store.loadCatalogConfig(tx, scope, customerId);
    const selected = new Set(config.itemIds);
    return new Map(items.filter((item) => selected.has(item.id)).map((item) => [item.id, item]));
  }

  /**
   * Staff who hear about a submitted or changed request: the customer's owner and active sales staff,
   * then active staff whose role grants `quotation.draft` (other than the Founder), then Founders.
   */
  private async recipientsInTx(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string,
  ): Promise<string[]> {
    const ids = new Set<string>();
    const owner = await this.store.customerOwnerUserId(tx, scope, customerId);
    if (owner !== null) ids.add(owner);
    for (const userId of await this.users.userIdsWithRole(scope, 'sales', tx)) ids.add(userId);
    if (ids.size === 0) {
      const roles = (await this.store.rolesGranting(tx, scope, 'quotation.draft')).filter(
        (role) => role !== 'founder' && !PORTAL_ROLE_KEYS.includes(role),
      );
      for (const userId of await this.holdersOfRoles(tx, scope, roles)) ids.add(userId);
    }
    if (ids.size === 0) {
      for (const userId of await this.users.userIdsWithRole(scope, 'founder', tx)) ids.add(userId);
    }
    return [...ids];
  }

  private async holdersOfRoles(
    tx: DbTransaction,
    scope: TxScope,
    roles: readonly RoleKey[],
  ): Promise<string[]> {
    if (roles.length === 0) return [];
    if (this.users.userIdsWithRoles !== undefined) {
      const byRole = await this.users.userIdsWithRoles(scope, roles, tx);
      return roles.flatMap((role) => byRole.get(role) ?? []);
    }
    const ids: string[] = [];
    for (const role of roles) {
      ids.push(...(await this.users.userIdsWithRole(scope, role, tx)));
    }
    return ids;
  }

  private async notifyStaff(
    tx: DbTransaction,
    recipientIds: readonly string[],
    notice: { title: string; body: string; link: string; dedupeKey: string },
  ): Promise<void> {
    for (const userId of recipientIds) {
      await this.notify.notifyUser(tx, { userId, ...notice });
    }
  }
}
