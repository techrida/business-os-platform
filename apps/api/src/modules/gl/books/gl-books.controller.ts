import {
  type AdviserSignoffDto,
  type GlBooksDto,
  type PostingExceptionDto,
  type PostingRunDetailDto,
  type PostingRunDto,
  type TieOutDto,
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
    throw new Error('not implemented');
  }

  @Patch('books')
  @Can('gl.books.manage')
  updateBooks(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown): Promise<GlBooksDto> {
    throw new Error('not implemented');
  }

  @Post('books/start-trial')
  @Can('gl.books.manage')
  startTrial(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown): Promise<GlBooksDto> {
    throw new Error('not implemented');
  }

  @Post('books/rebuild')
  @HttpCode(202)
  @Can('gl.books.manage')
  rebuild(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown): Promise<PostingRunDto> {
    throw new Error('not implemented');
  }

  @Post('books/open')
  @HttpCode(202)
  @Can('gl.books.open')
  open(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<PostingRunDto> {
    throw new Error('not implemented');
  }

  @Get('posting-runs')
  @Can('gl.books.manage')
  listRuns(@Query() raw: unknown, @Res({ passthrough: true }) res: Response): Promise<PostingRunDto[]> {
    throw new Error('not implemented');
  }

  @Get('posting-runs/:id')
  @Can('gl.books.manage')
  getRun(@Param('id', ParseUUIDPipe) id: string, @Query() raw: unknown): Promise<PostingRunDetailDto> {
    throw new Error('not implemented');
  }

  @Get('exceptions')
  @Can('gl.account.read')
  listExceptions(@Query() raw: unknown, @Res({ passthrough: true }) res: Response): Promise<PostingExceptionDto[]> {
    throw new Error('not implemented');
  }

  @Post('exceptions/:id/retry')
  @Can('gl.exception.resolve')
  retryException(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingExceptionDto> {
    throw new Error('not implemented');
  }

  @Post('exceptions/:id/ignore')
  @Can('gl.exception.resolve')
  ignoreException(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PostingExceptionDto> {
    throw new Error('not implemented');
  }

  @Get('signoffs')
  @Can('gl.account.read')
  listSignoffs(): Promise<AdviserSignoffDto[]> {
    throw new Error('not implemented');
  }

  @Post('signoffs')
  @HttpCode(201)
  @Can('gl.books.manage')
  recordSignoff(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown): Promise<AdviserSignoffDto> {
    throw new Error('not implemented');
  }

  @Get('tie-outs')
  @Can('gl.books.manage')
  tieOuts(@Query() raw: unknown): Promise<TieOutDto[]> {
    throw new Error('not implemented');
  }
}
