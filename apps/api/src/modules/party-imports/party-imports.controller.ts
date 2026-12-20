// Routes of the unified 19-column party import (v0.8.0, 0981), under /v1/imports. Thin on purpose: the upload is read
// here (csv-body.ts), every rule is in PartyImportsService. One master file (rows selected by party_type) is uploaded
// once; preview/commit checks staff and the role write grants for the party types the file/rows carry inside the
// service (customer.write / vendor.write / partners.write). Commit needs no Idempotency-Key: it is idempotent by the
// batch's status.
//   POST /v1/imports?filename=          body .csv/.xlsx/.ods   201 the previewed batch with its rows
//   POST /v1/imports/:id/resolution                            200 the batch after the Q-7 merge/new row choice
//   POST /v1/imports/:id/commit                                200 the committed batch (the same body when repeated)
//   GET  /v1/imports/:id                                       200 the batch with its rows
//   GET  /v1/imports?kind=                                     200 the newest batches, without rows
import {
  ListPartyImportsQuerySchema,
  PreviewPartyImportQuerySchema,
  ResolvePartyImportRowBodySchema,
  type PartyImportBatch,
  type PartyImportDetail,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { readImportBody } from './csv-body';
import { importFormatOf } from './party-import.files';
import { PartyImportsService } from './party-imports.service';

@Controller('v1/imports')
export class PartyImportsController {
  constructor(private readonly imports: PartyImportsService) {}

  @Get()
  @AnyAuthenticated()
  list(@Query() query: unknown): Promise<PartyImportBatch[]> {
    return this.imports.list(parseOr400(ListPartyImportsQuerySchema, query).kind);
  }

  @Post()
  @AnyAuthenticated()
  async preview(@Query() query: unknown, @Req() req: Request): Promise<PartyImportDetail> {
    const { filename } = parseOr400(PreviewPartyImportQuerySchema, query);
    const body = await readImportBody(req);
    const format = importFormatOf(filename, body.contentType);
    if (format === null)
      throw new BadRequestException({
        code: 'bad_request',
        reason: 'import_file_invalid',
        message: 'Upload a .csv, .xlsx or .ods file.',
      });
    return this.imports.preview(filename, body.bytes, format);
  }

  @Post(':id/resolution')
  @HttpCode(200)
  @AnyAuthenticated()
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PartyImportDetail> {
    return this.imports.resolve(id, parseOr400(ResolvePartyImportRowBodySchema, body));
  }

  @Post(':id/commit')
  @HttpCode(200)
  @AnyAuthenticated()
  commit(@Param('id', ParseUUIDPipe) id: string): Promise<PartyImportDetail> {
    return this.imports.commit(id);
  }

  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PartyImportDetail> {
    return this.imports.get(id);
  }
}
