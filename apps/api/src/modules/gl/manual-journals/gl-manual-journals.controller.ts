import {
  CreateManualJournalBodySchema,
  ManualJournalListQuerySchema,
  ReverseManualJournalBodySchema,
  UpdateManualJournalBodySchema,
  VersionBodySchema,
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
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlManualJournalsService } from './gl-manual-journals.service';

@Controller('v1/gl/manual-journals')
export class GlManualJournalsController {
  constructor(private readonly journals: GlManualJournalsService) {}

  @Get()
  @Can('gl.journal.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.journals.list(parseOr400(ManualJournalListQuerySchema, query));
    setTotalCount(res, result.total);
    return result.rows;
  }

  @Get(':id')
  @Can('gl.journal.read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.journals.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('gl.journal.prepare')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.journals.create(
      parseOr400(CreateManualJournalBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Patch(':id')
  @Can('gl.journal.prepare')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.journals.update(
      id,
      parseOr400(UpdateManualJournalBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('gl.journal.prepare')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.journals.submit(id, parseOr400(VersionBodySchema, body), requireIdempotencyKey(key));
  }

  @Post(':id/discard')
  @HttpCode(200)
  @Can('gl.journal.prepare')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.journals.discard(
      id,
      parseOr400(VersionBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/reverse')
  @HttpCode(201)
  @Can('gl.journal.prepare')
  reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.journals.reverse(
      id,
      parseOr400(ReverseManualJournalBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
}
