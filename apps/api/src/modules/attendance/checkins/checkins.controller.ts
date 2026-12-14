import {
  AcceptConsentBodySchema,
  AttachCheckinPhotoBodySchema,
  CreateCheckinBodySchema,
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
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AttendanceConsentService } from './consent.service';
import { AttendanceCheckinsService } from './checkins.service';

@Controller('v1/attendance')
export class AttendanceCheckinsController {
  constructor(
    private readonly consent: AttendanceConsentService,
    private readonly checkins: AttendanceCheckinsService,
  ) {}

  @Get('consent')
  @Can('attendance.checkin')
  state() {
    throw new Error('not implemented');
  }

  @Post('consent/accept')
  @HttpCode(200)
  @Can('attendance.checkin')
  accept(@Body() body: unknown) {
    void AcceptConsentBodySchema;
    void this.consent;
    throw new Error('not implemented');
  }

  @Post('consent/withdraw')
  @HttpCode(200)
  @Can('attendance.checkin')
  withdraw() {
    throw new Error('not implemented');
  }

  @Post('checkins')
  @HttpCode(201)
  @Can('attendance.checkin')
  create(@Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    void CreateCheckinBodySchema;
    void requireIdempotencyKey;
    throw new Error('not implemented');
  }

  @Post('checkins/:id/photo')
  @HttpCode(200)
  @Can('attendance.checkin')
  attach(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    void AttachCheckinPhotoBodySchema;
    void id;
    void body;
    throw new Error('not implemented');
  }

  @Get('today')
  @Can('attendance.checkin')
  today() {
    throw new Error('not implemented');
  }
}
