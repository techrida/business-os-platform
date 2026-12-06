// HTTP routes of payments made (P7 unit F11). Thin on purpose: parsing here, every rule in PayoutsService. Each
// command names its permission with @Can; reads are open to any signed-in user and the service refuses a caller who
// holds neither payout permission. Every POST and PATCH needs an Idempotency-Key. The proof-files routes are
// declared before `:id`.
import {
  AddPayoutProofBodySchema,
  ConfirmPayoutBodySchema,
  PayoutListQuerySchema,
  PayoutProofFileBodySchema,
  RecordPayoutBodySchema,
  RejectPayoutBodySchema,
  ReversePayoutBodySchema,
  UpdatePayoutBodySchema,
  WithdrawPayoutBodySchema,
  type DocumentVersionDto,
  type PayoutDetailDto,
  type PayoutDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { parseContentLength } from '../../platform/documents/documents.controller';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { PayoutsService } from './payouts.service';

@Controller('v1/payouts')
export class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  /** 200 with the page of payouts, header X-Total-Count. 403 without a payout permission. */
  @Get()
  @AnyAuthenticated()
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayoutDto[]> {
    const { rows, total } = await this.payouts.list(parseOr400(PayoutListQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  /** 201 with `{ documentId, versionId, uploadPath }` for a proof of a payable request. */
  @Post('proof-files')
  @HttpCode(201)
  @Can('payables.payout.record')
  createProofFile(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.createProofFile(parseOr400(PayoutProofFileBodySchema, body), key);
  }

  /** The raw file bytes for a version from `proof-files`. Any id that is not a payout proof of this entity is 404. */
  @Put('proof-files/:docId/versions/:verId/content')
  @Can('payables.payout.record')
  uploadProofFile(
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('verId', ParseUUIDPipe) verId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    const length = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) {
      // A body parser already consumed the stream: the client sent the file as application/json or a form.
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.payouts.receiveProofFile(docId, verId, req, length);
  }

  /** 200 with the payout; 404 outside the acting entity. */
  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PayoutDetailDto> {
    return this.payouts.get(id);
  }

  /** 201 with the recorded payout. */
  @Post()
  @HttpCode(201)
  @Can('payables.payout.record')
  record(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.record(parseOr400(RecordPayoutBodySchema, body), key);
  }

  /** 200 with the changed payout; only its recorder, only while recorded. */
  @Patch(':id')
  @Can('payables.payout.record')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.update(id, parseOr400(UpdatePayoutBodySchema, body), key);
  }

  /** 200 with the confirmed payout: numbered, its NPR value frozen, the bills settled. */
  @Post(':id/confirm')
  @HttpCode(200)
  @Can('payables.payout.confirm')
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.confirmCommand(id, parseOr400(ConfirmPayoutBodySchema, body), key);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @Can('payables.payout.confirm')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.reject(id, parseOr400(RejectPayoutBodySchema, body), key);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @Can('payables.payout.record')
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.withdraw(id, parseOr400(WithdrawPayoutBodySchema, body), key);
  }

  /** 200 with the reversed payout; its allocations are reversed and the bills re-opened. */
  @Post(':id/reverse')
  @HttpCode(200)
  @Can('payables.payout.confirm')
  reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.reverseCommand(id, parseOr400(ReversePayoutBodySchema, body), key);
  }

  @Post(':id/proofs')
  @HttpCode(200)
  @Can('payables.payout.record')
  addProof(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payouts.addProof(id, parseOr400(AddPayoutProofBodySchema, body), key);
  }
}
