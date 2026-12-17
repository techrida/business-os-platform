import {
  CreatePayrollPayoutBatchBodySchema,
  LinkSalaryProofBodySchema,
  PayrollReportQuerySchema,
  SalaryProofFileBodySchema,
  type DocumentVersionDto,
  type PayoutBatchDetailDto,
  type PayrollReportDto,
  type PayrollRunOutputsDto,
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
} from '@nestjs/common';
import type { Request } from 'express';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseContentLength } from '../../../platform/documents/documents.controller';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PayrollOutputsService } from './payroll-outputs.service';

@Controller('v1/payroll')
export class PayrollOutputsController {
  constructor(private readonly outputs: PayrollOutputsService) {}

  @Post('runs/:id/payout-proof-files')
  @HttpCode(201)
  @Can('payables.payout.record')
  createProofFile(
    @Param('id', ParseUUIDPipe) runId: string,
    @Body() body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    return this.outputs.createProofFile(runId, parseOr400(SalaryProofFileBodySchema, body));
  }

  @Put('runs/:id/payout-proof-files/:docId/versions/:verId/content')
  @Can('payables.payout.record')
  receiveProofFile(
    @Param('id', ParseUUIDPipe) runId: string,
    @Param('docId', ParseUUIDPipe) documentId: string,
    @Param('verId', ParseUUIDPipe) versionId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    return this.outputs.receiveProofFile(
      runId,
      documentId,
      versionId,
      req,
      parseContentLength(req.headers['content-length']),
    );
  }

  @Post('runs/:id/payout-proofs')
  @HttpCode(200)
  @Can('payables.payout.record')
  linkProof(
    @Param('id', ParseUUIDPipe) runId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayrollRunOutputsDto> {
    return this.outputs.linkProof(
      runId,
      parseOr400(LinkSalaryProofBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Get('runs/:id/outputs')
  @AnyAuthenticated()
  outputsOf(@Param('id', ParseUUIDPipe) runId: string): Promise<PayrollRunOutputsDto> {
    return this.outputs.outputs(runId);
  }

  @Post('runs/:id/payout-batch')
  @HttpCode(201)
  @Can('payroll.run.prepare')
  createPayoutBatch(
    @Param('id', ParseUUIDPipe) runId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutBatchDetailDto> {
    return this.outputs.createPayoutBatch(
      runId,
      parseOr400(CreatePayrollPayoutBatchBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Get('reports/:key')
  @Can('payroll.report.read')
  report(@Param('key') key: string, @Query() query: unknown): Promise<PayrollReportDto> {
    return this.outputs.report(key, parseOr400(PayrollReportQuerySchema, query));
  }
}
