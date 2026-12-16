import {
  CreateOpeningJournalBodySchema,
  OpeningItemPreviewQuerySchema,
  type ManualJournalDetailDto,
  type OpeningItemImportDto,
  type OpeningStatusDto,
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
} from '@nestjs/common';
import type { Request } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { readCsvBody } from '../../party-imports/csv-body';
import { GlOpeningService } from './gl-opening.service';

@Controller('v1/gl/opening')
export class GlOpeningController {
  constructor(private readonly opening: GlOpeningService) {}

  @Get()
  @Can('gl.journal.prepare')
  status(): Promise<OpeningStatusDto> {
    return this.opening.status();
  }

  @Post('trial-balance')
  @HttpCode(201)
  @Can('gl.journal.prepare')
  createJournal(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<ManualJournalDetailDto> {
    return this.opening.createJournal(
      parseOr400(CreateOpeningJournalBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post('items/preview')
  @HttpCode(201)
  @Can('gl.journal.prepare')
  async preview(@Query() query: unknown, @Req() req: Request): Promise<OpeningItemImportDto> {
    const { filename } = parseOr400(OpeningItemPreviewQuerySchema, query);
    return this.opening.preview(filename, await readCsvBody(req));
  }

  @Get('items/imports/:id')
  @Can('gl.journal.prepare')
  getImport(@Param('id', ParseUUIDPipe) id: string): Promise<OpeningItemImportDto> {
    return this.opening.getImport(id);
  }

  @Post('items/imports/:id/commit')
  @HttpCode(200)
  @Can('gl.journal.prepare')
  commit(@Param('id', ParseUUIDPipe) id: string): Promise<OpeningItemImportDto> {
    return this.opening.commit(id);
  }
}
