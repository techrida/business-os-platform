import {
  AmendTaxReturnBodySchema,
  FileTaxReturnBodySchema,
  OpenTaxReturnBodySchema,
  RecordTaxPaymentBodySchema,
  TaxProofFileBodySchema,
  TaxReturnListQuerySchema,
  VersionBodySchema,
  type DocumentVersionDto,
  type PayoutDetailDto,
  type TaxReturnDto,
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
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { Can } from '../../../platform/authz/decorators';
import { parseContentLength } from '../../../platform/documents/documents.controller';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { TaxPaymentsService } from './tax-payments.service';
import { TaxReturnsService } from './tax-returns.service';

const EmptyQuerySchema = z.strictObject({});

@Controller('v1/tax')
export class TaxReturnsController {
  constructor(
    private readonly returns: TaxReturnsService,
    private readonly payments: TaxPaymentsService,
  ) {}

  @Get('returns')
  @Can('tax.register.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TaxReturnDto[]> {
    const { rows, total } = await this.returns.list(parseOr400(TaxReturnListQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  @Get('returns/:id')
  @Can('tax.register.read')
  get(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown): Promise<TaxReturnDto> {
    parseOr400(EmptyQuerySchema, query);
    return this.returns.get(id);
  }

  @Post('returns/:id/export')
  @HttpCode(200)
  @Can('tax.register.read')
  exportReturn(@Param('id', ParseUUIDPipe) id: string): Promise<TaxReturnDto> {
    return this.returns.exportReturn(id);
  }

  @Post('returns')
  @HttpCode(201)
  @Can('tax.return.prepare')
  open(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TaxReturnDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.returns.open(parseOr400(OpenTaxReturnBodySchema, body), key);
  }

  @Post('returns/:id/prepare')
  @HttpCode(200)
  @Can('tax.return.prepare')
  prepare(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TaxReturnDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.returns.prepare(id, parseOr400(VersionBodySchema, body), key);
  }

  @Post('returns/:id/file')
  @HttpCode(200)
  @Can('tax.return.file')
  file(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TaxReturnDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.returns.file(id, parseOr400(FileTaxReturnBodySchema, body), key);
  }

  @Post('returns/:id/amend')
  @HttpCode(201)
  @Can('tax.return.file')
  amend(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TaxReturnDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.returns.amend(id, parseOr400(AmendTaxReturnBodySchema, body), key);
  }

  @Post('payments')
  @HttpCode(201)
  @Can('tax.return.file')
  recordPayment(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutDetailDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.payments.record(parseOr400(RecordTaxPaymentBodySchema, body), key);
  }

  @Post('proof-files')
  @HttpCode(201)
  @Can('tax.return.file')
  createProofFile(
    @Body() body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    return this.payments.createProofFile(parseOr400(TaxProofFileBodySchema, body));
  }

  @Put('proof-files/:docId/versions/:verId/content')
  @Can('tax.return.file')
  uploadProofFile(
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('verId', ParseUUIDPipe) verId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    const length = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.payments.receiveProofFile(docId, verId, req, length);
  }
}
