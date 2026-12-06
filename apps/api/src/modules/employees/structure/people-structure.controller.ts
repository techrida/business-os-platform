// HTTP routes of the structure chart and the gaps list (P7 unit H03), for the screens of H06.
import { LineManagerQuerySchema, type PeopleGapsDto, type StructureDto } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { StructureReadService } from './structure-read.service';

@Controller('v1/people')
export class PeopleStructureController {
  constructor(private readonly read: StructureReadService) {}

  @Get('structure')
  @Can('employee.directory.read')
  structure(@Query() query: unknown): Promise<StructureDto> {
    return this.read.structure(parseOr400(LineManagerQuerySchema, query).on);
  }

  @Get('gaps')
  @Can('people.structure.manage')
  gaps(): Promise<PeopleGapsDto> {
    return this.read.gaps();
  }
}
