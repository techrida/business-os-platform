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
    return this.consent.state();
  }

  @Post('consent/accept')
  @HttpCode(200)
  @Can('attendance.checkin')
  accept(@Body() body: unknown) {
    return this.consent.accept(parseOr400(AcceptConsentBodySchema, body));
  }

  @Post('consent/withdraw')
  @HttpCode(200)
  @Can('attendance.checkin')
  withdraw() {
    return this.consent.withdraw();
  }

  @Post('checkins')
  @HttpCode(201)
  @Can('attendance.checkin')
  create(@Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return this.checkins.create(
      parseOr400(CreateCheckinBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post('checkins/:id/photo')
  @HttpCode(200)
  @Can('attendance.checkin')
  attach(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.checkins.attachPhoto(id, parseOr400(AttachCheckinPhotoBodySchema, body));
  }

  @Get('today')
  @Can('attendance.checkin')
  today() {
    return this.checkins.today();
  }
}
