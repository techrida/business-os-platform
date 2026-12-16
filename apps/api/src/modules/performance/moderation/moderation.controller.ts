import type { PerformanceReviewDto } from '@bos/contracts';
import {
  AcknowledgeReviewBodySchema,
  AddReviewAddendumBodySchema,
  FinaliseReviewBodySchema,
  ModerateReviewBodySchema,
  PeopleVersionBodySchema,
} from '@bos/contracts';
import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PerformanceModerationService } from './moderation.service';

@Controller('v1/performance/reviews')
export class PerformanceModerationController {
  constructor(private readonly moderation: PerformanceModerationService) {}

  @Post(':id/moderate')
  @HttpCode(200)
  @Can('performance.manage')
  moderate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.moderation.moderate(id, parseOr400(ModerateReviewBodySchema, body));
  }

  @Post(':id/release')
  @HttpCode(200)
  @Can('performance.manage')
  release(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.moderation.release(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/acknowledge')
  @HttpCode(200)
  @Can('performance.respond')
  acknowledge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.moderation.acknowledge(id, parseOr400(AcknowledgeReviewBodySchema, body));
  }

  @Post(':id/finalise')
  @HttpCode(200)
  @Can('performance.manage')
  finalise(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.moderation.finalise(id, parseOr400(FinaliseReviewBodySchema, body));
  }

  @Post(':id/addendum')
  @HttpCode(200)
  @Can('performance.manage')
  addAddendum(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PerformanceReviewDto> {
    return this.moderation.addAddendum(id, parseOr400(AddReviewAddendumBodySchema, body));
  }
}
