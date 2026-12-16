import {
  EmployeePayableListQuerySchema,
  EmployeePayoutProofFileBodySchema,
  RecordEmployeePayoutBodySchema,
  type DocumentVersionDto,
  type EmployeePayableDto,
  type PayoutDetailDto,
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
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { parseContentLength } from '../../../platform/documents/documents.controller';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { EmployeePayoutsService } from './employee-payouts.service';

@Controller('v1/employee-payables')
export class EmployeePayoutsController {
  constructor(private readonly payouts: EmployeePayoutsService) {}

  @Get()
  @Can('payables.payout.record')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EmployeePayableDto[]> {
    const { rows, total } = await this.payouts.list(
      parseOr400(EmployeePayableListQuerySchema, query),
    );
    setTotalCount(res, total);
    return rows;
  }

  @Post('payouts')
  @HttpCode(201)
  @Can('payables.payout.record')
  record(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<PayoutDetailDto> {
    return this.payouts.record(
      parseOr400(RecordEmployeePayoutBodySchema, body),
      requireIdempotencyKey(idempotencyKey),
    );
  }

  @Post('proof-files')
  @HttpCode(201)
  @Can('payables.payout.record')
  createProofFile(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    return this.payouts.createProofFile(
      parseOr400(EmployeePayoutProofFileBodySchema, body),
      requireIdempotencyKey(idempotencyKey),
    );
  }

  @Put('proof-files/:docId/versions/:verId/content')
  @Can('payables.payout.record')
  receiveProofFile(
    @Param('docId', ParseUUIDPipe) documentId: string,
    @Param('verId', ParseUUIDPipe) versionId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    return this.payouts.receiveProofFile(
      documentId,
      versionId,
      req,
      parseContentLength(req.headers['content-length']),
    );
  }
}
