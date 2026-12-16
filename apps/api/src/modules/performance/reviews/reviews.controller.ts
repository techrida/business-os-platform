import type {
  PerformanceGoalDto,
  PerformanceReviewDto,
  PerformanceReviewListItemDto,
  ReviewProjectOptionDto,
} from '@bos/contracts';
import {
  InviteProjectManagerBodySchema,
  ListPerformanceReviewsQuerySchema,
  PerformancePartKindSchema,
  PutReviewGoalsBodySchema,
  SaveReviewPartBodySchema,
  SubmitReviewPartBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PerformanceGoalsService } from './review-goals.service';
import { PerformanceReviewPartsService } from './review-parts.service';
import { PerformanceReviewsService } from './reviews.service';

@Controller('v1/performance/reviews')
export class PerformanceReviewsController {
  constructor(
    private readonly reviews: PerformanceReviewsService,
    private readonly parts: PerformanceReviewPartsService,
    private readonly goals: PerformanceGoalsService,
  ) {}

  @Get()
  @Can('performance.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PerformanceReviewListItemDto[]> {
    const parsed = parseOr400(ListPerformanceReviewsQuerySchema, query);
    const { items, total } = await this.reviews.list(parsed);
    setTotalCount(res, total);
    return items;
  }

  @Get(':id')
  @Can('performance.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PerformanceReviewDto> {
    return this.reviews.get(id);
  }

  @Put(':id/parts/:kind')
  @Can('performance.respond')
  savePart(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') kind: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.parts.save(
      id,
      parseOr400(PerformancePartKindSchema, kind),
      parseOr400(SaveReviewPartBodySchema, body),
    );
  }

  @Post(':id/parts/:kind/submit')
  @HttpCode(200)
  @Can('performance.respond')
  submitPart(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') kind: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.parts.submit(
      id,
      parseOr400(PerformancePartKindSchema, kind),
      parseOr400(SubmitReviewPartBodySchema, body),
    );
  }

  @Get(':id/goals')
  @Can('performance.read')
  listGoals(@Param('id', ParseUUIDPipe) id: string): Promise<PerformanceGoalDto[]> {
    return this.goals.list(id);
  }

  @Put(':id/goals')
  @Can('performance.respond')
  putGoals(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceGoalDto[]> {
    return this.goals.put(id, parseOr400(PutReviewGoalsBodySchema, body));
  }

  @Post(':id/invite-pm')
  @HttpCode(200)
  @Can('performance.respond')
  invitePm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.parts.invite(id, parseOr400(InviteProjectManagerBodySchema, body));
  }

  @Get(':id/projects')
  @Can('performance.respond')
  projectOptions(@Param('id', ParseUUIDPipe) id: string): Promise<ReviewProjectOptionDto[]> {
    return this.parts.projectOptions(id);
  }
}
