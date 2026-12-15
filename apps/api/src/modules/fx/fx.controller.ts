import {
  CorrectFxRateBodySchema,
  CreateFxRevaluationBodySchema,
  FxRateCorrectionListQuerySchema,
  FxRevaluationListQuerySchema,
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
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { FxRateCorrectionsService } from './fx-rate-corrections.service';
import { FxRevaluationsService } from './fx-revaluations.service';

@Controller('v1')
export class FxController {
  constructor(
    private readonly corrections: FxRateCorrectionsService,
    private readonly runs: FxRevaluationsService,
  ) {}

  @Post('admin/fx-rates/:id/correct')
  @HttpCode(202)
  @Can('settings.fx_rate.write')
  correct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.corrections.request(
      id,
      parseOr400(CorrectFxRateBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Get('fx/rate-corrections')
  @AnyAuthenticated()
  listCorrections(@Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    return this.corrections
      .list(parseOr400(FxRateCorrectionListQuerySchema, query))
      .then((result) => {
        setTotalCount(res, result.total);
        return result.items;
      });
  }

  @Get('fx/revaluations')
  @AnyAuthenticated()
  listRevaluations(@Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    return this.runs.list(parseOr400(FxRevaluationListQuerySchema, query)).then((result) => {
      setTotalCount(res, result.total);
      return result.items;
    });
  }

  @Get('fx/revaluations/:id')
  @AnyAuthenticated()
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.detail(id);
  }

  @Post('fx/revaluations')
  @HttpCode(201)
  @Can('fx.revalue')
  create(@Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return this.runs.create(
      parseOr400(CreateFxRevaluationBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post('fx/revaluations/:id/submit')
  @HttpCode(200)
  @Can('fx.revalue')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.runs.submit(id, parseOr400(VersionBodySchema, body), requireIdempotencyKey(key));
  }
}
