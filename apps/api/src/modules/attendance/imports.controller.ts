// Routes of the attendance file import and its error queue (P7 unit H17), under /v1/attendance. Thin: the upload is
// read here (import-body.ts) and every rule is in AttendanceImportsService. A preview reads a raw body plus a query,
// as the party import does (the API has no multipart parser). Commit needs an Idempotency-Key so a double click
// replays the first result; resolving an error does not add a punch, the corrected line comes in a new file.
import {
  ListAttendanceImportsQuerySchema,
  PeopleVersionBodySchema,
  PreviewAttendanceImportQuerySchema,
  ResolveImportErrorBodySchema,
  type AttendanceImportBatchDetailDto,
  type AttendanceImportBatchDto,
  type AttendanceImportErrorDto,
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
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { readAttendanceFileBody } from './import-body';
import { AttendanceImportsService } from './imports.service';

@Controller('v1/attendance')
export class AttendanceImportsController {
  constructor(private readonly imports: AttendanceImportsService) {}

  @Post('imports/preview')
  @HttpCode(201)
  @Can('attendance.import')
  async preview(
    @Query() query: unknown,
    @Req() req: Request,
  ): Promise<AttendanceImportBatchDetailDto> {
    const preview = parseOr400(PreviewAttendanceImportQuerySchema, query);
    return this.imports.preview(preview, await readAttendanceFileBody(req));
  }

  @Post('imports/:id/commit')
  @HttpCode(200)
  @Can('attendance.import')
  commit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<AttendanceImportBatchDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.imports.commit(id, parseOr400(PeopleVersionBodySchema, body), key);
  }

  @Post('imports/:id/discard')
  @HttpCode(200)
  @Can('attendance.import')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceImportBatchDto> {
    return this.imports.discard(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Get('imports')
  @Can('attendance.raw.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttendanceImportBatchDto[]> {
    const { items, total } = await this.imports.list(
      parseOr400(ListAttendanceImportsQuerySchema, query),
    );
    setTotalCount(res, total);
    return items;
  }

  @Get('imports/:id')
  @Can('attendance.raw.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AttendanceImportBatchDetailDto> {
    return this.imports.get(id);
  }

  @Get('imports/:id/errors')
  @Can('attendance.raw.read')
  listErrors(@Param('id', ParseUUIDPipe) id: string): Promise<AttendanceImportErrorDto[]> {
    return this.imports.listErrors(id);
  }

  @Post('import-errors/:id/resolve')
  @HttpCode(200)
  @Can('attendance.import')
  resolveError(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceImportErrorDto> {
    return this.imports.handleError(id, parseOr400(ResolveImportErrorBodySchema, body), 'resolved');
  }

  @Post('import-errors/:id/ignore')
  @HttpCode(200)
  @Can('attendance.import')
  ignoreError(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceImportErrorDto> {
    return this.imports.handleError(id, parseOr400(ResolveImportErrorBodySchema, body), 'ignored');
  }
}
