// HTTP routes of review cycles (P7 unit H24, section 8f). Thin on purpose: parsing here with the contracts of
// people/performance.ts, every rule in PerformanceCyclesService. Every route needs performance.manage.
import {
  CreatePerformanceCycleBodySchema,
  PeopleVersionBodySchema,
  PutCycleParticipantsBodySchema,
  UpdatePerformanceCycleBodySchema,
  type PerformanceCycleDetailDto,
  type PerformanceCycleDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { PerformanceCyclesService } from './cycles.service';

@Controller('v1/performance/cycles')
export class PerformanceCyclesController {
  constructor(private readonly cycles: PerformanceCyclesService) {}

  @Get()
  @Can('performance.manage')
  list(): Promise<PerformanceCycleDto[]> {
    return this.cycles.list();
  }

  @Get(':id')
  @Can('performance.manage')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PerformanceCycleDetailDto> {
    return this.cycles.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('performance.manage')
  create(@Body() body: unknown): Promise<PerformanceCycleDto> {
    return this.cycles.create(parseOr400(CreatePerformanceCycleBodySchema, body));
  }

  @Patch(':id')
  @Can('performance.manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDto> {
    return this.cycles.update(id, parseOr400(UpdatePerformanceCycleBodySchema, body));
  }

  @Put(':id/participants')
  @Can('performance.manage')
  putParticipants(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDetailDto> {
    return this.cycles.putParticipants(id, parseOr400(PutCycleParticipantsBodySchema, body));
  }

  @Post(':id/open')
  @HttpCode(200)
  @Can('performance.manage')
  open(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDto> {
    return this.cycles.open(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/advance')
  @HttpCode(200)
  @Can('performance.manage')
  advance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDto> {
    return this.cycles.advance(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/close')
  @HttpCode(200)
  @Can('performance.manage')
  close(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDto> {
    return this.cycles.close(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/discard')
  @HttpCode(200)
  @Can('performance.manage')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceCycleDto> {
    return this.cycles.discard(id, parseOr400(PeopleVersionBodySchema, body));
  }
}
