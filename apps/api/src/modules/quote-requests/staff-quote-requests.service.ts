// The staff side of quote requests (0984): incoming requests to review, dismiss, or link to the quotation they
// became. Staff with quotation read/write reach them; the acting entity's requests only (tenant + organization).
import type {
  MarkQuoteRequestConvertedBody,
  QuoteRequestDetail,
  QuoteRequestListItem,
} from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { assertStaffCaller, QuoteRequestCaller } from './quote-requests.caller';
import {
  QUOTE_REQUEST_AUDIT_ENTITY,
  toQuoteRequestDetail,
  toQuoteRequestListItem,
} from './quote-requests.rules';
import { QUOTE_REQUEST_STORE, type QuoteRequestStore } from './quote-requests.store';

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Quote request not found' });
const notOpen = () =>
  new ConflictException({
    code: 'quote_request_not_open',
    message: 'This quote request is no longer open',
  });

@Injectable()
export class StaffQuoteRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(QUOTE_REQUEST_STORE) private readonly store: QuoteRequestStore,
    private readonly caller: QuoteRequestCaller,
    private readonly audit: AuditService,
  ) {}

  /** Incoming requests in the acting entity: requested first, then newest. */
  list(): Promise<QuoteRequestListItem[]> {
    const { scope, actor, principal } = this.caller.current();
    assertStaffCaller(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await this.store.listRequests(tx, scope);
        return rows.map(toQuoteRequestListItem);
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<QuoteRequestDetail> {
    const { scope, actor, principal } = this.caller.current();
    assertStaffCaller(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.store.getRequest(tx, scope, id);
        if (row === undefined) throw notFound();
        return toQuoteRequestDetail(row);
      },
      READ_ONLY,
    );
  }

  dismiss(id: string): Promise<QuoteRequestDetail> {
    const { scope, actor, principal } = this.caller.current();
    assertStaffCaller(principal);
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const locked = await this.store.lockRequest(tx, scope, id);
      if (locked === undefined) throw notFound();
      if (locked.status !== 'requested') throw notOpen();
      await this.store.updateStatus(tx, scope, id, 'dismissed', null, now);
      await this.audit.record(tx, {
        action: 'quote_request.dismissed',
        entityType: QUOTE_REQUEST_AUDIT_ENTITY,
        entityId: id,
        before: { status: locked.status },
        after: { status: 'dismissed' },
      });
      const row = await this.store.getRequest(tx, scope, id);
      if (row === undefined) throw notFound();
      return toQuoteRequestDetail(row);
    });
  }

  markConverted(id: string, body: MarkQuoteRequestConvertedBody): Promise<QuoteRequestDetail> {
    const { scope, actor, principal } = this.caller.current();
    assertStaffCaller(principal);
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const locked = await this.store.lockRequest(tx, scope, id);
      if (locked === undefined) throw notFound();
      if (locked.status !== 'requested') throw notOpen();
      const customerId = await this.store.quotationCustomer(tx, scope, body.quotationId);
      if (customerId === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Quotation not found' });
      }
      if (customerId !== locked.customerId) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'The quotation belongs to another customer',
        });
      }
      await this.store.updateStatus(tx, scope, id, 'converted', body.quotationId, now);
      await this.audit.record(tx, {
        action: 'quote_request.converted',
        entityType: QUOTE_REQUEST_AUDIT_ENTITY,
        entityId: id,
        before: { status: locked.status },
        after: { status: 'converted', quotationId: body.quotationId },
      });
      const row = await this.store.getRequest(tx, scope, id);
      if (row === undefined) throw notFound();
      return toQuoteRequestDetail(row);
    });
  }
}
