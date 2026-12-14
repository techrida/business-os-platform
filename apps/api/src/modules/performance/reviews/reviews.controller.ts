import type {
  PerformanceGoalDto,
  PerformanceReviewDto,
  PerformanceReviewListItemDto,
  ReviewProjectOptionDto,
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
  ) {
    void this.reviews;
    void this.parts;
    void this.goals;
    void setTotalCount;
    void parseOr400;
  }

  @Get()
  @Can('performance.read')
  list(
    @Query() _query: unknown,
    @Res({ passthrough: true }) _res: Response,
  ): Promise<PerformanceReviewListItemDto[]> {
    throw new Error('not implemented');
  }

  @Get(':id')
  @Can('performance.read')
  get(@Param('id', ParseUUIDPipe) _id: string): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  @Put(':id/parts/:kind')
  @Can('performance.respond')
  savePart(
    @Param('id', ParseUUIDPipe) _id: string,
    @Param('kind') _kind: string,
    @Body() _body: unknown,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  @Post(':id/parts/:kind/submit')
  @HttpCode(200)
  @Can('performance.respond')
  submitPart(
    @Param('id', ParseUUIDPipe) _id: string,
    @Param('kind') _kind: string,
    @Body() _body: unknown,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  @Get(':id/goals')
  @Can('performance.read')
  listGoals(@Param('id', ParseUUIDPipe) _id: string): Promise<PerformanceGoalDto[]> {
    throw new Error('not implemented');
  }

  @Put(':id/goals')
  @Can('performance.respond')
  putGoals(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<PerformanceGoalDto[]> {
    throw new Error('not implemented');
  }

  @Post(':id/invite-pm')
  @HttpCode(200)
  @Can('performance.respond')
  invitePm(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  @Get(':id/projects')
  @Can('performance.respond')
  projectOptions(@Param('id', ParseUUIDPipe) _id: string): Promise<ReviewProjectOptionDto[]> {
    throw new Error('not implemented');
  }
}
