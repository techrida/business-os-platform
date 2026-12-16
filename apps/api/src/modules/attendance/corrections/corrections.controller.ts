import {
  CreateAttendanceCorrectionBodySchema,
  ListAttendanceCorrectionsQuerySchema,
  PeopleVersionBodySchema,
  UpdateAttendanceCorrectionBodySchema,
  type AttendanceCorrectionDto,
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
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AttendanceCorrectionsService } from './corrections.service';

@Controller('v1/attendance/corrections')
export class AttendanceCorrectionsController {
  constructor(private readonly corrections: AttendanceCorrectionsService) {}

  @Post()
  @Can('attendance.correct')
  create(@Body() body: unknown): Promise<AttendanceCorrectionDto> {
    return this.corrections.create(parseOr400(CreateAttendanceCorrectionBodySchema, body));
  }

  @Patch(':id')
  @Can('attendance.correct')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceCorrectionDto> {
    return this.corrections.update(id, parseOr400(UpdateAttendanceCorrectionBodySchema, body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('attendance.correct')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<AttendanceCorrectionDto> {
    const k = requireIdempotencyKey(key);
    return this.corrections.submit(id, parseOr400(PeopleVersionBodySchema, body), k);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('attendance.correct')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendanceCorrectionDto> {
    return this.corrections.cancel(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Get()
  @Can('attendance.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttendanceCorrectionDto[]> {
    const { items, total } = await this.corrections.list(
      parseOr400(ListAttendanceCorrectionsQuerySchema, query),
    );
    setTotalCount(res, total);
    return items;
  }

  @Get(':id')
  @Can('attendance.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AttendanceCorrectionDto> {
    return this.corrections.get(id);
  }
}
