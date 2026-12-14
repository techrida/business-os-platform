import {
  GlExceptionListQuerySchema,
  IgnoreExceptionBodySchema,
  OpenBooksBodySchema,
  RecordSignoffBodySchema,
  TieOutQuerySchema,
  UpdateGlBooksBodySchema,
  VersionBodySchema,
  limitOffset,
  type AdviserSignoffDto,
  type GlBooksDto,
  type PostingExceptionDto,
  type PostingRunDetailDto,
  type PostingRunDto,
  type TieOutDto,
} from '@bos/contracts';
import { z } from 'zod';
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
  Req,
  Res,
  Optional,
  Inject,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import type { AuthenticatedRequest } from '../../../platform/auth/claims';
import { JwtVerifier } from '../../../platform/auth/jwt-verifier';
import {
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../../platform/auth/step-up';
import { GlBooksService } from './gl-books.service';
import { GlExceptionsService } from './gl-exceptions.service';
import { AdviserSignoffsService } from './adviser-signoffs.service';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { setTotalCount } from '../../../platform/list';
import { assertRecentIdToken } from '../../../platform/auth/step-up';

const PostingRunsQuerySchema = z.strictObject({ ...limitOffset({ max: 100, fallback: 25 }) });

@Controller('v1/gl')
export class GlBooksController {
  constructor(
    private readonly books: GlBooksService,
    private readonly exceptions: GlExceptionsService,
    private readonly signoffs: AdviserSignoffsService,
    private readonly verifier: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  @Get('books')
  @Can('gl.account.read')
  getBooks(): Promise<GlBooksDto> {
    return this.books.get();
  }

  @Patch('books')
  @Can('gl.books.manage')
  updateBooks(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<GlBooksDto> {
    return this.books.update(parseOr400(UpdateGlBooksBodySchema, raw), requireIdempotencyKey(key));
  }

  @Post('books/start-trial')
  @Can('gl.books.manage')
  startTrial(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<GlBooksDto> {
    return this.books.startTrial(parseOr400(VersionBodySchema, raw), requireIdempotencyKey(key));
  }

  @Post('books/rebuild')
  @HttpCode(202)
  @Can('gl.books.manage')
  rebuild(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingRunDto> {
    return this.books.startRebuild(parseOr400(VersionBodySchema, raw), requireIdempotencyKey(key));
  }

  @Post('books/open')
  @HttpCode(202)
  @Can('gl.books.open')
  async open(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<PostingRunDto> {
    const body = parseOr400(OpenBooksBodySchema, raw);
    const idempotencyKey = requireIdempotencyKey(key);
    await assertRecentIdToken(
      this.verifier,
      idToken,
      req.auth?.userId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
    return this.books.open(body, idempotencyKey);
  }

  @Get('posting-runs')
  @Can('gl.books.manage')
  listRuns(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PostingRunDto[]> {
    return (async () => {
      const query = parseOr400(PostingRunsQuerySchema, raw);
      const result = await this.books.listRuns(query);
      setTotalCount(res, result.total);
      return result.items;
    })();
  }

  @Get('posting-runs/:id')
  @Can('gl.books.manage')
  async getRun(@Param('id', ParseUUIDPipe) id: string): Promise<PostingRunDetailDto> {
    return this.books.getRun(id);
  }

  @Post('posting-runs/:id/export')
  @HttpCode(200)
  @Can('gl.books.manage')
  exportRun(@Param('id', ParseUUIDPipe) id: string): Promise<PostingRunDetailDto> {
    return this.books.exportRun(id);
  }

  @Get('exceptions')
  @Can('gl.account.read')
  listExceptions(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PostingExceptionDto[]> {
    return (async () => {
      const result = await this.exceptions.list(parseOr400(GlExceptionListQuerySchema, raw));
      setTotalCount(res, result.total);
      return result.items;
    })();
  }

  @Post('exceptions/:id/retry')
  @Can('gl.exception.resolve')
  retryException(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingExceptionDto> {
    return (async () => {
      await this.exceptions.assertExists(id);
      const body = parseOr400(VersionBodySchema, raw);
      return this.exceptions.retry(id, body, requireIdempotencyKey(key));
    })();
  }

  @Post('exceptions/:id/ignore')
  @Can('gl.exception.resolve')
  ignoreException(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingExceptionDto> {
    return (async () => {
      await this.exceptions.assertExists(id);
      const body = parseOr400(IgnoreExceptionBodySchema, raw);
      return this.exceptions.ignore(id, body, requireIdempotencyKey(key));
    })();
  }

  @Get('signoffs')
  @Can('gl.account.read')
  listSignoffs(): Promise<AdviserSignoffDto[]> {
    return this.signoffs.list();
  }

  @Post('signoffs')
  @HttpCode(201)
  @Can('gl.books.manage')
  recordSignoff(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<AdviserSignoffDto> {
    return this.signoffs.record(
      parseOr400(RecordSignoffBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get('tie-outs')
  @Can('gl.books.manage')
  tieOuts(@Query() raw: unknown): Promise<TieOutDto[]> {
    return this.books.tieOutsNow(parseOr400(TieOutQuerySchema, raw));
  }
}
