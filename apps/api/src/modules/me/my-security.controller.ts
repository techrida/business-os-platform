// The caller's own sign-in methods (PROD-U34). The caller acts only on themselves: their ZITADEL id comes from the
// verified token, never from the path or body (a key id in the path is looked up among the caller's own keys).
//   GET    /v1/me/security                          -> MySecurity
//   POST   /v1/me/security/password                 -> 204 (the current password is the proof; no step-up)
//   POST   /v1/me/security/password-link            -> 204, mails a link to set a password
//   POST   /v1/me/security/authenticator-app        -> 200 AuthenticatorAppSetup              STEP-UP
//   POST   /v1/me/security/authenticator-app/verify -> 204
//   DELETE /v1/me/security/authenticator-app        -> 204                                    STEP-UP
//   DELETE /v1/me/security/security-keys/:id        -> 204                                    STEP-UP
//   DELETE /v1/me/security/passkeys/:id             -> 204                                    STEP-UP
//   POST   /v1/me/security/add-key/:kind            -> 200 AddKeyLink (passkey | security_key) STEP-UP
//   POST   /v1/me/security/sign-in-check            -> 200 SignInCheck (X-C06: is the sign-in's first factor recent?)
// Step-up is the approvals one: the BFF forwards the ID token in x-bos-id-token, and it must be the access token's
// user's, from a sign-in within STEP_UP_MAX_AGE_SECONDS; otherwise 401 `step_up_required`.
import {
  type AddKeyLink,
  type AuthenticatorAppSetup,
  type MySecurity,
  type SignInCheck,
  SignInCheckRequestSchema,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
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
import { MySecurityService } from './my-security.service';

@AnyAuthenticated()
@Controller('v1/me/security')
export class MySecurityController {
  constructor(
    private readonly security: MySecurityService,
    private readonly verifier: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(): Promise<MySecurity> {
    return this.security.get();
  }

  @Post('password')
  @HttpCode(204)
  changePassword(@Body() body: unknown): Promise<void> {
    return this.security.changePassword(body);
  }

  @Post('password-link')
  @HttpCode(204)
  sendPasswordLink(): Promise<void> {
    return this.security.sendPasswordLink();
  }

  @Post('authenticator-app')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async startAuthenticatorApp(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<AuthenticatorAppSetup> {
    await this.stepUp(req, idToken);
    return this.security.startAuthenticatorApp(body);
  }

  @Post('authenticator-app/verify')
  @HttpCode(204)
  verifyAuthenticatorApp(@Body() body: unknown): Promise<void> {
    return this.security.verifyAuthenticatorApp(body);
  }

  @Delete('authenticator-app')
  @HttpCode(204)
  async removeAuthenticatorApp(
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<void> {
    await this.stepUp(req, idToken);
    await this.security.removeAuthenticatorApp();
  }

  @Delete('security-keys/:id')
  @HttpCode(204)
  async removeSecurityKey(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<void> {
    await this.stepUp(req, idToken);
    await this.security.removeSecurityKey(id);
  }

  @Delete('passkeys/:id')
  @HttpCode(204)
  async removePasskey(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<void> {
    await this.stepUp(req, idToken);
    await this.security.removePasskey(id);
  }

  /** The fresh sign-in also refreshes the sign-in host's session, so the add page starts on a fresh one. */
  @Post('add-key/:kind')
  @HttpCode(200)
  async addKeyLink(
    @Param('kind') kind: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<AddKeyLink> {
    await this.stepUp(req, idToken);
    return this.security.addKeyLink(kind);
  }

  /**
   * X-C06, during the BFF's OIDC callback: the ZITADEL session comes from the `sid` of the sign-in's own ID token,
   * verified for the access token's user, so a caller can only ever check their own session.
   */
  @Post('sign-in-check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async signInCheck(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<SignInCheck> {
    const parsed = SignInCheckRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'bad_request',
        message: parsed.error.issues[0]?.message ?? 'Bad request',
      });
    }
    if (!idToken) return { result: 'rejected', reason: 'no_id_token' };
    const sub = req.auth?.userId;
    if (!sub) return { result: 'rejected', reason: 'id_token_invalid' };
    let payload;
    try {
      // How recent `auth_time` is was already checked by the BFF.
      payload = await this.verifier.verifyIdToken(idToken, sub);
    } catch {
      return { result: 'rejected', reason: 'id_token_invalid' };
    }
    const sid = payload.sid;
    if (typeof sid !== 'string' || sid.length === 0) {
      return { result: 'rejected', reason: 'no_session_id' };
    }
    return this.security.signInCheck(sid, parsed.data.notBefore);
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
