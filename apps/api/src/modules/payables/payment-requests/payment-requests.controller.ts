// REST routes of payment requests (P4 unit A2) under /v1/payables/payment-requests. Every route needs
// payables.payment.request (Finance) except the detail read, which also allows payout staff (R-99). Every
// write takes an Idempotency-Key. Approval is through the approvals inbox (route payment_request); nothing here
// pays out (AD1).
import { CloseShortBodySchema, RequestPaymentBodySchema } from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { setMoneyTotals, setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import {
  CancelPaymentRequestBodySchema,
  ListPaymentRequestsQuerySchema,
  PaymentRequestItemsQuerySchema,
} from './payment-request.rules';
import {
  PaymentRequestsService,
  type PaymentRequestDetailDto,
  type PaymentRequestDto,
  type PaymentRequestListRowDto,
  type PaymentRequestItemDto,
} from './payment-requests.service';

@Controller('v1/payables/payment-requests')
export class PaymentRequestsController {
  constructor(private readonly requests: PaymentRequestsService) {}

  /**
   * The entity's payment requests, newest first. Query: `status` (repeatable), `q`, `limit` (default 25, at most
   * 100), `offset`; X-Total-Count is the number of all matches and X-Money-Totals their amounts per currency.
   * Each row names its vendor and says whether the caller may open the vendor's page.
   */
  @Get()
  @Can('payables.payment.request')
  list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentRequestListRowDto[]> {
    return this.requests
      .list(parseOr400(ListPaymentRequestsQuerySchema, query))
      .then(({ rows, total, totals }) => {
        setTotalCount(res, total);
        setMoneyTotals(res, totals);
        return rows;
      });
  }

  /** Available approved-bill balances for the payment request entry screen. */
  @Get('items')
  @Can('payables.payment.request')
  items(@Query() raw: unknown): Promise<PaymentRequestItemDto[]> {
    return this.requests.listItems(parseOr400(PaymentRequestItemsQuerySchema, raw));
  }

  /**
   * Approved-bill balances held back only because the vendor has no active verified bank account, so the entry
   * screen can name the vendor and the fix. Same permission and scope as `items`.
   */
  @Get('items/without-bank-account')
  @Can('payables.payment.request')
  itemsWithoutBankAccount(): Promise<PaymentRequestItemDto[]> {
    return this.requests.listItemsWithoutBankAccount();
  }

  /** The service checks the request or payout grant (R-99); 404 outside the acting entity or its reach. */
  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentRequestDetailDto> {
    return this.requests.get(id);
  }

  /** 201 with the draft. 409 no_verified_bank_account or OVER_ALLOCATION. */
  @Post()
  @HttpCode(201)
  @Can('payables.payment.request')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PaymentRequestDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.requests.create(parseOr400(RequestPaymentBodySchema, body), idempotencyKey);
  }

  /** 200 with the request in pending_approval. 422 NO_ELIGIBLE_APPROVER when nobody may approve it. */
  @Post(':id/submit')
  @HttpCode(200)
  @Can('payables.payment.request')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<PaymentRequestDto> {
    return this.requests.submit(id, requireIdempotencyKey(key));
  }

  /** 200 with the cancelled draft. 409 for anything but a draft (a payout may exist on an approved request). */
  @Post(':id/cancel')
  @HttpCode(200)
  @Can('payables.payment.request')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PaymentRequestDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.requests.cancel(
      id,
      parseOr400(CancelPaymentRequestBodySchema, body),
      idempotencyKey,
    );
  }

  /** 200 with the request closed short (paid, its unpaid remainder recorded). 409 unless part-paid with no recorded payout. */
  @Post(':id/close-short')
  @HttpCode(200)
  @Can('payables.payout.confirm')
  closeShort(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PaymentRequestDetailDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.requests.closeShort(id, parseOr400(CloseShortBodySchema, body), idempotencyKey);
  }
}
