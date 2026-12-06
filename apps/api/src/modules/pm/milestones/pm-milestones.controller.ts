// /v1/pm/projects/:projectId/milestones. Thin: parses the contract bodies and hands every rule to
// PmMilestonesService. @Can is the route check; project reach is the service's (404 on reads, 403 on writes).
import {
  CreateMilestoneBodySchema,
  type MilestoneDto,
  UpdateMilestoneBodySchema,
} from '@bos/contracts';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PmMilestonesService } from './pm-milestones.service';

@Controller('v1/pm/projects/:projectId/milestones')
export class PmMilestonesController {
  constructor(private readonly milestones: PmMilestonesService) {}

  /** 200 `{ items }` in `seq` order, each with its deliverables. 404 when the project is out of reach. */
  @Get()
  @Can('project.read')
  list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<{ items: MilestoneDto[] }> {
    return this.milestones.list(projectId);
  }

  @Get(':milestoneId')
  @Can('project.read')
  get(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ): Promise<MilestoneDto> {
    return this.milestones.get(projectId, milestoneId);
  }

  /** 201. 422 `project_has_no_sales_order`, `schedule_line_not_found`, `schedule_line_taken`, `schedule_line_is_time`, `project_read_only`. */
  @Post()
  @Can('project.milestone.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<MilestoneDto> {
    return this.milestones.create(projectId, parseOr400(CreateMilestoneBodySchema, body));
  }

  /** 200. 409 stale `expectedVersion`; 422 `accepted_only_by_sign_off`, `milestone_accepted`. */
  @Patch(':milestoneId')
  @Can('project.milestone.write')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() body: unknown,
  ): Promise<MilestoneDto> {
    return this.milestones.update(
      projectId,
      milestoneId,
      parseOr400(UpdateMilestoneBodySchema, body),
    );
  }
}
