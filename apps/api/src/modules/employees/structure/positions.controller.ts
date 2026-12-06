// HTTP routes of job positions (P7 unit H03). Thin on purpose: parsing here, every rule in PositionsService. The
// create needs an Idempotency-Key.
import {
  CreatePositionBodySchema,
  ListPositionsQuerySchema,
  PeopleVersionBodySchema,
  UpdatePositionBodySchema,
  type PositionDto,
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
import { PositionsService } from './positions.service';

@Controller('v1/positions')
export class PositionsController {
  constructor(private readonly positions: PositionsService) {}

  @Get()
  @Can('employee.directory.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PositionDto[]> {
    const { items, total } = await this.positions.list(parseOr400(ListPositionsQuerySchema, query));
    setTotalCount(res, total);
    return items;
  }

  @Post()
  @Can('people.structure.manage')
  create(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PositionDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.positions.create(parseOr400(CreatePositionBodySchema, body), key);
  }

  @Patch(':id')
  @Can('people.structure.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<PositionDto> {
    return this.positions.update(id, parseOr400(UpdatePositionBodySchema, body));
  }

  @Post(':id/retire')
  @HttpCode(200)
  @Can('people.structure.manage')
  retire(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<PositionDto> {
    return this.positions.retire(id, parseOr400(PeopleVersionBodySchema, body).expectedVersion);
  }
}
