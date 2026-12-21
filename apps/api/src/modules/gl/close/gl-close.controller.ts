import {
  PeriodCloseItemKeySchema,
  SignCloseItemBodySchema,
  VersionBodySchema,
  WaiveCloseItemBodySchema,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';

function parseKey(raw: string) {
  const parsed = PeriodCloseItemKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException({ code: 'bad_request', message: 'Unknown checklist item' });
  }
  return parsed.data;
}

@Controller('v1/gl')
export class GlCloseController {
  constructor(
    private readonly close: GlCloseService,
    private readonly years: GlYearCloseService,
  ) {}

  @Get('periods/:id/checklist')
  @AnyAuthenticated()
  getChecklist(@Param('id', ParseUUIDPipe) id: string) {
    return this.close.getChecklist(id);
  }

  @Post('periods/:id/checklist/items/:key/sign')
  @HttpCode(200)
  @Can('gl.period.close')
  sign(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('key') key: string,
    @Headers('idempotency-key') idem: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.close.sign(
      id,
      parseKey(key),
      parseOr400(SignCloseItemBodySchema, raw),
      requireIdempotencyKey(idem),
    );
  }

  @Post('periods/:id/checklist/items/:key/waive')
  @HttpCode(200)
  @Can('gl.period.close')
  waive(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('key') key: string,
    @Headers('idempotency-key') idem: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.close.waive(
      id,
      parseKey(key),
      parseOr400(WaiveCloseItemBodySchema, raw),
      requireIdempotencyKey(idem),
    );
  }

  @Post('fiscal-years/:id/close')
  @HttpCode(200)
  @Can('gl.period.close')
  closeYear(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idem: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.years.close(id, parseOr400(VersionBodySchema, raw), requireIdempotencyKey(idem));
  }
}
