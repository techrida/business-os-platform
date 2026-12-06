// Posting rule sets (P7 unit F06): create a draft (from the active set or the template), save its rules, submit it
// (active at once in setup books, else through the gl_rule_set approval), and preview a posting. A rule set is
// frozen once it leaves draft (a trigger); approval activates it, a return or rejection puts it back to draft.
import type {
  CreateRuleSetBody,
  PostingPreviewBody,
  PostingPreviewDto,
  PostingRuleSetDetailDto,
  PostingRuleSetDto,
  SaveRulesBody,
  SubmitRuleSetBody,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { PostingPreviewService } from '../engine/posting-preview.service';
import { GlRulesCaller } from './gl-rules.caller';

export const GL_RULE_ERROR_CODES = {
  rule_set_draft_exists: HttpStatus.CONFLICT,
  rule_set_no_active: HttpStatus.CONFLICT,
  rule_set_not_draft: HttpStatus.CONFLICT,
  rule_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  rule_set_unbalanced: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_original_missing: HttpStatus.NOT_FOUND,
} as const;
export type GlRuleErrorCode = keyof typeof GL_RULE_ERROR_CODES;

export class GlRuleError extends HttpException {
  constructor(code: GlRuleErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_RULE_ERROR_CODES[code],
    );
  }
}

@Injectable()
export class GlRulesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlRulesCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly preview: PostingPreviewService,
    private readonly loaders: PostingLoaderRegistry,
  ) {}

  list(): Promise<PostingRuleSetDto[]> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<PostingRuleSetDetailDto> {
    throw new Error('not implemented');
  }

  create(_body: CreateRuleSetBody, _key: string): Promise<PostingRuleSetDetailDto> {
    throw new Error('not implemented');
  }

  saveRules(_id: string, _body: SaveRulesBody, _key: string): Promise<PostingRuleSetDetailDto> {
    throw new Error('not implemented');
  }

  submit(_id: string, _body: SubmitRuleSetBody, _key: string): Promise<PostingRuleSetDto> {
    throw new Error('not implemented');
  }

  previewFor(_body: PostingPreviewBody): Promise<PostingPreviewDto> {
    throw new Error('not implemented');
  }

  /** The subject, on approval. */
  activate(_tx: DbTransaction, _id: string): Promise<void> {
    throw new Error('not implemented');
  }

  /** The subject, on return or rejection. */
  returnToDraft(_tx: DbTransaction, _id: string): Promise<void> {
    throw new Error('not implemented');
  }
}
