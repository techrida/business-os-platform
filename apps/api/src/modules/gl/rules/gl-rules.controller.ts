// REST routes of posting rule sets and the posting preview under /v1/gl (P7 unit F06). Thin: parsing here, the rules
// in GlRulesService. Reads need gl.account.read, writes gl.rules.write; every write takes an Idempotency-Key.
import {
  CreateRuleSetBodySchema,
  PostingPreviewBodySchema,
  SaveRulesBodySchema,
  SubmitRuleSetBodySchema,
  type PostingPreviewDto,
  type PostingRuleSetDetailDto,
  type PostingRuleSetDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlRulesService } from './gl-rules.service';

@Controller('v1/gl')
export class GlRulesController {
  constructor(private readonly rules: GlRulesService) {}

  /** 200 with every rule set of the entity, newest version first. */
  @Get('rule-sets')
  @Can('gl.account.read')
  list(): Promise<PostingRuleSetDto[]> {
    return this.rules.list();
  }

  /** 200 with the set and its rules. 404 unknown id or another company's. */
  @Get('rule-sets/:id')
  @Can('gl.account.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PostingRuleSetDetailDto> {
    return this.rules.get(id);
  }

  /** 201 with the new draft. 409 rule_set_draft_exists, rule_set_no_active. */
  @Post('rule-sets')
  @HttpCode(201)
  @Can('gl.rules.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingRuleSetDetailDto> {
    const body = parseOr400(CreateRuleSetBodySchema, raw);
    return this.rules.create(body, requireIdempotencyKey(key));
  }

  /** 200 with the set. 404; 409 conflict, rule_set_not_draft; 422 rule_invalid. */
  @Put('rule-sets/:id/rules')
  @HttpCode(200)
  @Can('gl.rules.write')
  async saveRules(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingRuleSetDetailDto> {
    await this.rules.get(id); // R-78: another tenant's id is 404 before its body is read
    const body = parseOr400(SaveRulesBodySchema, raw);
    return this.rules.saveRules(id, body, requireIdempotencyKey(key));
  }

  /** 200 with the set. 404; 409 conflict, rule_set_not_draft; 422 rule_set_unbalanced, NO_ELIGIBLE_APPROVER. */
  @Post('rule-sets/:id/submit')
  @HttpCode(200)
  @Can('gl.rules.write')
  async submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingRuleSetDto> {
    await this.rules.get(id); // R-78: another tenant's id is 404 before its body is read
    const body = parseOr400(SubmitRuleSetBodySchema, raw);
    return this.rules.submit(id, body, requireIdempotencyKey(key));
  }

  /** 200 with the lines or the failure. A read, so no Idempotency-Key. 404 posting_original_missing. */
  @Post('posting-preview')
  @HttpCode(200)
  @Can('gl.account.read')
  preview(@Body() raw: unknown): Promise<PostingPreviewDto> {
    return this.rules.previewFor(parseOr400(PostingPreviewBodySchema, raw));
  }
}
