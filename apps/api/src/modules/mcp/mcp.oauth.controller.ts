// Public OAuth 2.1 endpoints MCP clients use: metadata, dynamic client registration (RFC 7591),
// the authorize redirect to ZITADEL, our callback completion and the token endpoint.
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Res,
  UseFilters,
} from '@nestjs/common';
import type { Response } from 'express';

import { Public } from '../../platform/auth/public.decorator';
import { McpOAuthExceptionFilter } from './mcp-oauth.filter';
import {
  McpOAuthService,
  type CompleteResult,
  type RegisteredClientResponse,
} from './mcp.oauth.service';

@Public()
@Controller('v1/mcp/well-known')
export class McpWellKnownController {
  constructor(private readonly oauth: McpOAuthService) {}

  /** RFC 9728 OAuth protected-resource metadata. */
  @Get('oauth-protected-resource')
  protectedResource(): Record<string, unknown> {
    return this.oauth.protectedResourceMetadata();
  }

  /** RFC 8414 authorization-server metadata. */
  @Get('oauth-authorization-server')
  authorizationServer(): Record<string, unknown> {
    return this.oauth.authorizationServerMetadata();
  }
}

@Public()
@Controller('v1/mcp/oauth')
@UseFilters(McpOAuthExceptionFilter)
export class McpOAuthController {
  constructor(private readonly oauth: McpOAuthService) {}

  /** RFC 7591 dynamic client registration (public PKCE clients). */
  @Post('register')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  register(@Body() body: unknown): Promise<RegisteredClientResponse> {
    return this.oauth.registerClient(body);
  }

  /** Validate the client request, store a pending session and redirect to ZITADEL. */
  @Get('authorize')
  async authorize(@Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const { redirectUrl } = await this.oauth.authorize(query);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, redirectUrl);
  }

  /** Exchange the ZITADEL code for a one-time MCP authorization code and redirect the client. */
  @Post('complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  complete(@Body() body: unknown): Promise<CompleteResult> {
    return this.oauth.complete(body);
  }

  /** OAuth token endpoint: authorization_code with PKCE verification, or refresh_token proxy. */
  @Post('token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  token(@Body() body: unknown): Promise<Record<string, unknown>> {
    return this.oauth.token(body);
  }
}
