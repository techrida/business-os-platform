// HTTP routes for comments on business records (US-113, unit C01). Thin on purpose: parsing here, every rule in
// CommentsService. Any signed-in caller reaches the service, which refuses portal callers (403) and answers 404 when
// the parent record is out of the caller's read reach.
import {
  type CommentDto,
  CreateCommentBodySchema,
  EditCommentBodySchema,
  ListCommentsQuerySchema,
  RemoveCommentBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { setTotalCount, type HeaderTarget } from '../../platform/list/total-count';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { CommentsService } from './comments.service';

@Controller('v1/comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  /** 200 with one page of the record's comments, oldest first; `X-Total-Count` carries the total. */
  @Get()
  @AnyAuthenticated()
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: HeaderTarget,
  ): Promise<CommentDto[]> {
    const { rows, total } = await this.comments.list(parseOr400(ListCommentsQuerySchema, raw));
    setTotalCount(res, total);
    return rows;
  }

  /** 201 with the new comment. */
  @Post()
  @AnyAuthenticated()
  create(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() raw: unknown,
  ): Promise<CommentDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.comments.create(parseOr400(CreateCommentBodySchema, raw), key);
  }

  /** 200 with the edited comment. Only its author; anyone else gets 404. */
  @Patch(':id')
  @AnyAuthenticated()
  edit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() raw: unknown,
  ): Promise<CommentDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.comments.edit(id, parseOr400(EditCommentBodySchema, raw), key);
  }

  /** 200 with the removed comment. Its author, or a holder of comments.moderate with a reason. */
  @Post(':id/remove')
  @HttpCode(200)
  @AnyAuthenticated()
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() raw: unknown,
  ): Promise<CommentDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.comments.remove(id, parseOr400(RemoveCommentBodySchema, raw), key);
  }
}
