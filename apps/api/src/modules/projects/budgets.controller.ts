// HTTP routes of project budgets (P5-U3, US-208, D-P5-09/10). Thin on purpose: parsing here, every rule in
// BudgetsService, the only writer of project_budgets. Each route names its permission with @Can (route level); the
// service then checks the caller is on the budget's project and keeps reads inside the acting entity. A project's
// versions live under the project (`/v1/projects/:projectId/budgets`), one version under `/v1/project-budgets/:id`.
// Submit opens a `project_budget` approval request, so it is idempotent on its Idempotency-Key; the decision itself
// is taken in the approvals inbox (ProjectBudgetSubject).
import {
  CreateProjectBudgetBodySchema,
  type ProjectBudgetDto,
  SubmitProjectBudgetBodySchema,
  UpdateProjectBudgetBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { BudgetsService } from './budgets.service';

@Controller('v1')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  /** 200 with every budget version of the project (a short list, not paged); X-Total-Count is their number. */
  @Get('projects/:projectId/budgets')
  @Can('project.budget.read')
  async list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProjectBudgetDto[]> {
    const rows = await this.budgets.list(projectId);
    setTotalCount(res, rows.length);
    return rows;
  }

  /** 201 with the draft version (a baseline, or a revision with its reason). */
  @Post('projects/:projectId/budgets')
  @Can('project.budget.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<ProjectBudgetDto> {
    return this.budgets.create(projectId, parseOr400(CreateProjectBudgetBodySchema, body));
  }

  /** 200 with the version. 404 for a version the caller cannot read. */
  @Get('project-budgets/:id')
  @Can('project.budget.read')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<ProjectBudgetDto> {
    return this.budgets.get(id);
  }

  /** 200 with the draft and its replaced lines. 409 for a stale version or a version that is not a draft. */
  @Put('project-budgets/:id')
  @Can('project.budget.write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ProjectBudgetDto> {
    return this.budgets.update(id, parseOr400(UpdateProjectBudgetBodySchema, body));
  }

  /** 201 with the version, now pending approval. 400 without an Idempotency-Key or with a bad body. */
  @Post('project-budgets/:id/submit')
  @Can('project.budget.submit')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ProjectBudgetDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.budgets.submit(id, parseOr400(SubmitProjectBudgetBodySchema, body), key);
  }
}
