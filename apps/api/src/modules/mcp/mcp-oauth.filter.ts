// Renders McpOAuthError as the RFC 6749 token/authorization error body ({ error, error_description })
// instead of the API's general ErrorBody shape.
import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';

import { McpOAuthError } from './mcp.oauth.service';

@Catch(McpOAuthError)
export class McpOAuthExceptionFilter implements ExceptionFilter {
  catch(exception: McpOAuthError, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const res = host.switchToHttp().getResponse<Response>();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(exception.status).json({
      error: exception.error,
      ...(exception.description === undefined ? {} : { error_description: exception.description }),
    });
  }
}
