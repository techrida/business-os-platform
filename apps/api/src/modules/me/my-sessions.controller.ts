// The caller's own open sessions and sign-in history. The caller is always the signed-in user; no route accepts a user id.
//   GET  /v1/me/sessions              -> SessionDto[] (x-session-ref marks "This device")
//   POST /v1/me/sessions/:ref/revoke  -> 204, STEP-UP
//   POST /v1/me/sessions/revoke-others -> 200 RevokeOthersResult, STEP-UP
//   GET  /v1/me/sign-ins              -> SignInDto[]
//   POST /v1/me/sign-ins              -> 204 (the BFF reports a sign-in)
import {
  SESSION_REF_HEADER,
  type RevokeOthersResult,
  type SessionDto,
  type SignInDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Post,
  Req,
} from '@nestjs/common';

import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import {
  assertRecentIdToken,
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../platform/auth/step-up';
import { AnyAuthenticated } from '../../platform/authz/decorators';
import { MySessionsService } from './my-sessions.service';

@AnyAuthenticated()
@Controller('v1/me')
export class MySessionsController {
  constructor(
    private readonly sessions: MySessionsService,
    private readonly verifier: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  list(@Headers(SESSION_REF_HEADER) currentRef?: string): Promise<SessionDto[]> {
    return this.sessions.list(currentRef);
  }

  @Post('sessions/:ref/revoke')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(
    @Param('ref') ref: string,
    @Req() req: AuthenticatedRequest,
    @Headers(SESSION_REF_HEADER) currentRef?: string,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<void> {
    await this.stepUp(req, idToken);
    await this.sessions.revoke(ref, currentRef);
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revokeOthers(
    @Req() req: AuthenticatedRequest,
    @Headers(SESSION_REF_HEADER) currentRef?: string,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<RevokeOthersResult> {
    await this.stepUp(req, idToken);
    return this.sessions.revokeOthers(currentRef);
  }

  @Get('sign-ins')
  @Header('Cache-Control', 'no-store')
  signIns(): Promise<SignInDto[]> {
    return this.sessions.signIns();
  }

  @Post('sign-ins')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  recordSignIn(@Body() body: unknown): Promise<void> {
    return this.sessions.recordSignIn(body);
  }

  private stepUp(req: AuthenticatedRequest, idToken: string | undefined): Promise<void> {
    return assertRecentIdToken(
      this.verifier,
      idToken,
      req.auth?.userId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
  }
}
