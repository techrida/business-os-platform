// HTTP routes for invoice holds (unit C24, US-310), beside the receivables reads (apps/workspace calls
// /v1/receivables/*): GET and POST /v1/receivables/invoices/:id/holds and POST
// /v1/receivables/invoice-holds/:id/resolve. Thin on purpose: parsing here, every rule in InvoiceHoldsService. Opening
// and resolving need `receivables.hold.manage` (Finance and the Accountant), listing `ar.read` like the other
// receivables reads; the service checks the invoice and answers 404 for another entity's id.
import {
  type InvoiceHoldDto,
  OpenInvoiceHoldBodySchema,
  ResolveInvoiceHoldBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { ReceivablesCaller } from '../receivables.controller';
import { InvoiceHoldsService } from './invoice-holds.service';

@Controller('v1/receivables')
export class InvoiceHoldsController {
  constructor(
    private readonly holds: InvoiceHoldsService,
    private readonly caller: ReceivablesCaller,
  ) {}

  /** 200 with the invoice's holds, newest first. 404 outside the entity. */
  @Get('invoices/:id/holds')
  @Can('ar.read')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceHoldDto[]> {
    const { scope, actor } = this.caller.current();
    return this.holds.list(scope, actor, id);
  }

  /**
   * 201 with the new open hold. 400 disputed_amount_too_high; 404 outside the entity; 409 invoice_not_open, or
   * invoice_hold_open when the invoice already has an open hold.
   */
  @Post('invoices/:id/holds')
  @Can('receivables.hold.manage')
  open(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<InvoiceHoldDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { scope, actor } = this.caller.current();
    return this.holds.open(scope, actor, id, parseOr400(OpenInvoiceHoldBodySchema, body), key);
  }

  /** 200 with the resolved hold. 404 outside the entity; 409 invoice_hold_resolved, or conflict for a stale version. */
  @Post('invoice-holds/:id/resolve')
  @HttpCode(200)
  @Can('receivables.hold.manage')
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<InvoiceHoldDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { scope, actor } = this.caller.current();
    return this.holds.resolve(
      scope,
      actor,
      id,
      parseOr400(ResolveInvoiceHoldBodySchema, body),
      key,
    );
  }
}
