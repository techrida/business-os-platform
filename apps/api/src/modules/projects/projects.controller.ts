// HTTP routes of projects (P5-U3, US-206 to US-216, D-P5-02). Thin on purpose: parsing here, every rule in
// ProjectsLifecycleService, the only writer of a project's status. Each route names its permission with @Can (route
// level); the service then checks the caller is this project's Project Manager where the story says so and keeps
// reads inside the acting entity, so a project of another entity is a 404. Moves carry the project version (a stale
// one is a 409). Creating a manual project and asking to cancel are idempotent on their Idempotency-Key: both write
// something a retry must not repeat (a numbered project, an approval request).
import {
  ActivateProjectBodySchema,
  AwaitCustomerBodySchema,
  CompleteClosureItemBodySchema,
  CompleteProjectBodySchema,
  CreateManualProjectBodySchema,
  HoldProjectBodySchema,
  ListProjectsQuerySchema,
  MarkProjectPlannedBodySchema,
  MoveProjectToUatBodySchema,
  type ProjectDto,
  type ProjectListResponse,
  ReassignProjectManagerBodySchema,
  RequestProjectCancellationBodySchema,
  ResumeFromCustomerBodySchema,
  ResumeProjectBodySchema,
  RevertProjectFromUatBodySchema,
  UpdateProjectPlanBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { ProjectsLifecycleService } from './projects-lifecycle.service';

@Controller('v1/projects')
export class ProjectsController {
  constructor(private readonly lifecycle: ProjectsLifecycleService) {}

  /** 200 with the visible projects; X-Total-Count counts all matches before paging. */
  @Get()
  @Can('project.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProjectListResponse> {
    const { items, total } = await this.lifecycle.list(parseOr400(ListProjectsQuerySchema, query));
    setTotalCount(res, total);
    return items;
  }

  /** 201 with the draft ProjectDto of a project without a handover. 400 without an Idempotency-Key or a reason. */
  @Post()
  @Can('project.create')
  createManual(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.lifecycle.createManual(parseOr400(CreateManualProjectBodySchema, body), key);
  }

  /** 200 with the ProjectDto. 404 for a project the caller cannot read. */
  @Get(':id')
  @Can('project.read')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<ProjectDto> {
    return this.lifecycle.get(id);
  }

  /**
   * Plans a Draft or Planned project: name, scope, planned dates, team (an omitted field is kept). 409 once Active:
   * the plan then changes only through an approved change request. 422 invalid_plan_dates for an end before the start.
   */
  @Patch(':id/plan')
  @Can('project.write')
  updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.updatePlan(id, parseOr400(UpdateProjectPlanBodySchema, body));
  }

  /** Draft -> Planned. */
  @Post(':id/plan')
  @Can('project.write')
  markPlanned(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.markPlanned(id, parseOr400(MarkProjectPlannedBodySchema, body));
  }

  /** Planned -> Active, once the baseline budget is approved. */
  @Post(':id/activate')
  @Can('project.activate')
  activate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.activate(id, parseOr400(ActivateProjectBodySchema, body));
  }

  /** Planned or Active -> On Hold, with a reason. */
  @Post(':id/hold')
  @Can('project.hold')
  hold(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.hold(id, parseOr400(HoldProjectBodySchema, body));
  }

  /** On Hold -> Active. */
  @Post(':id/resume')
  @Can('project.hold')
  resume(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.resume(id, parseOr400(ResumeProjectBodySchema, body));
  }

  /** Active -> Awaiting Customer, with what the work waits for. */
  @Post(':id/await-customer')
  @Can('project.hold')
  awaitCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.lifecycle.awaitCustomer(id, parseOr400(AwaitCustomerBodySchema, body));
  }

  /** Awaiting Customer -> Active. */
  @Post(':id/resume-from-customer')
  @Can('project.hold')
  resumeFromCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.lifecycle.resumeFromCustomer(id, parseOr400(ResumeFromCustomerBodySchema, body));
  }

  /** Active -> UAT. */
  @Post(':id/uat')
  @Can('project.write')
  moveToUat(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.moveToUat(id, parseOr400(MoveProjectToUatBodySchema, body));
  }

  /** UAT -> Active, with a reason. */
  @Post(':id/uat/revert')
  @Can('project.write')
  revertFromUat(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.lifecycle.revertFromUat(id, parseOr400(RevertProjectFromUatBodySchema, body));
  }

  /** UAT -> Completed. 422 while the closure checklist is not complete. */
  @Post(':id/complete')
  @Can('project.close')
  complete(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectDto> {
    return this.lifecycle.complete(id, parseOr400(CompleteProjectBodySchema, body));
  }

  /** One closure item open -> done. Waiving goes through the UAT waiver workflow instead. */
  @Post(':id/closure-items')
  @Can('project.close')
  completeClosureItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.lifecycle.completeClosureItem(id, parseOr400(CompleteClosureItemBodySchema, body));
  }

  /** PMO or Management hand the project to another Project Manager, with a reason. */
  @Post(':id/project-manager')
  @Can('project.reassign_pm')
  reassignProjectManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.lifecycle.reassignProjectManager(
      id,
      parseOr400(ReassignProjectManagerBodySchema, body),
    );
  }

  /**
   * 201 with the project, unchanged until the `project_cancellation` request is approved. 400 without an
   * Idempotency-Key or a reason; 409 for a stale version, a status that cannot be cancelled or an open request.
   */
  @Post(':id/cancellation-request')
  @Can('project.hold')
  requestCancellation(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.lifecycle.requestCancellation(
      id,
      parseOr400(RequestProjectCancellationBodySchema, body),
      key,
    );
  }
}
