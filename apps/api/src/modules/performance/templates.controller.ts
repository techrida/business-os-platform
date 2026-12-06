// HTTP routes of review templates (P7 unit H24, section 8f). Thin on purpose: parsing here with the contracts of
// people/performance.ts, every rule in PerformanceTemplatesService. Every route needs performance.manage.
import {
  CreatePerformanceTemplateBodySchema,
  PeopleVersionBodySchema,
  SavePerformanceTemplateVersionBodySchema,
  type PerformanceTemplateDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { PerformanceTemplatesService } from './templates.service';

@Controller('v1/performance/templates')
export class PerformanceTemplatesController {
  constructor(private readonly templates: PerformanceTemplatesService) {}

  @Get()
  @Can('performance.manage')
  list(): Promise<PerformanceTemplateDto[]> {
    return this.templates.list();
  }

  @Post()
  @HttpCode(201)
  @Can('performance.manage')
  create(@Body() body: unknown): Promise<PerformanceTemplateDto> {
    return this.templates.create(parseOr400(CreatePerformanceTemplateBodySchema, body));
  }

  @Post(':id/versions')
  @HttpCode(200)
  @Can('performance.manage')
  saveVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceTemplateDto> {
    return this.templates.saveVersion(
      id,
      parseOr400(SavePerformanceTemplateVersionBodySchema, body),
    );
  }

  @Post(':id/versions/:versionId/publish')
  @HttpCode(200)
  @Can('performance.manage')
  publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: unknown,
  ): Promise<PerformanceTemplateDto> {
    return this.templates.publish(id, versionId, parseOr400(PeopleVersionBodySchema, body));
  }
}
