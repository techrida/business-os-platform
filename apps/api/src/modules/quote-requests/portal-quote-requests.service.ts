// The customer portal's quote request routes (0984). Serves the NFR "a customer sees only what we meant to
// show": only a customer principal with a party gets in (403 before any query), the catalog answers only the
// items visible to that customer, every list is limited to the caller's party, and the server snapshots each
// database item's price — a client-supplied rate is never read.
import type {
  CreateQuoteRequestBody,
  PortalQuoteRequest,
  PortalQuoteRequestCatalogItem,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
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

@Injectable()
export class PortalQuoteRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(QUOTE_REQUEST_STORE) private readonly store: QuoteRequestStore,
    private readonly caller: QuoteRequestCaller,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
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

  /** 201 with the saved request. Unknown/out-of-catalogue items are refused; prices are server snapshots. */
  create(body: CreateQuoteRequestBody): Promise<PortalQuoteRequest> {
    const { scope, actor, principal } = this.caller.current();
    assertCustomerCaller(principal);
    const customerId = principal.partyId!;
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const items = await this.store.listSellableCatalog(tx, scope);
      const config = await this.store.loadCatalogConfig(tx, scope, customerId);
      const selected = new Set(config.itemIds);
      const visible = new Map(
        items.filter((item) => selected.has(item.id)).map((item) => [item.id, item]),
      );
      const resolved = resolveQuoteRequestLines(body.lines, visible);
      const notes =
        body.notes === undefined || body.notes === null ? null : body.notes.trim() || null;
      const { number } = await this.numbering.issue(tx, QUOTE_REQUEST_SERIES, now);
      const request = await this.store.insertRequest(tx, scope, {
        customerId,
        requestNumber: number,
        notes,
        currencyCode: 'NPR',
        requestedByUserId: actor.id,
        now,
      });
      const lines = await this.store.insertLines(tx, scope, request.id, resolved);
      await this.audit.record(tx, {
        action: 'quote_request.created',
        entityType: QUOTE_REQUEST_AUDIT_ENTITY,
        entityId: request.id,
        after: {
          requestNumber: number,
          customerId,
          lineCount: resolved.length,
          currencyCode: request.currencyCode,
        },
      });
      return toPortalQuoteRequest({ ...request, lines });
    });
  }
}
