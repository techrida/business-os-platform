// The Streamable HTTP MCP endpoint. Protected like every API route: class-level @AnyAuthenticated
// keeps AuthGuard and the tenancy interceptor active, and McpUnauthorizedFilter adds the RFC 9728
// WWW-Authenticate pointer to a 401.
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Res,
  UseFilters,
} from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { McpServerService } from './mcp.server.service';
import { McpUnauthorizedFilter } from './mcp-unauthorized.filter';

@Controller('v1/mcp')
@AnyAuthenticated()
@UseFilters(McpUnauthorizedFilter)
export class McpController {
  constructor(private readonly server: McpServerService) {}

  /** JSON-RPC 2.0 over POST. Notifications answer 202 with an empty body. */
  @Post()
  async post(
    @Body() body: unknown,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-entity-id') entityId: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.server.handlePost(body, {
      authorization: authorization ?? '',
      entityId,
      organizationId,
    });
    res.status(result.status);
    if (result.body === undefined) {
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(result.body);
  }

  /** Streamable HTTP has no GET stream in this server: answer 405 with Allow. */
  @Get()
  @HttpCode(405)
  @Header('Allow', 'POST, DELETE')
  get(): void {}

  /** Session termination is a no-op (the server is stateless); 204 is the required answer. */
  @Delete()
  @HttpCode(204)
  delete(): void {}
}
