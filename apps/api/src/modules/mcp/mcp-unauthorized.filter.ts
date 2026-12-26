// The MCP endpoint answers an unauthenticated 401 with the RFC 9728 pointer clients use to find
// the protected-resource metadata (and from there the authorization server). The global
// ErrorBodyFilter keeps handling every other route; this filter only wraps UnauthorizedException
// on McpController so AuthGuard itself stays untouched.
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { AppConfig } from '../../platform/config/config';
import { newCorrelationId } from '../../platform/obs/correlation';
import {
  REQUEST_ID_HEADER,
  type CorrelatedRequest,
} from '../../platform/tenancy/correlation.middleware';
import { currentCorrelationId } from '../../platform/tenancy/request-context';

const trimSlash = (value: string): string => value.replace(/\/+$/, '');

@Catch(UnauthorizedException)
export class McpUnauthorizedFilter implements ExceptionFilter {
  constructor(private readonly config: AppConfig) {}

  catch(exception: UnauthorizedException, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const req = http.getRequest<CorrelatedRequest & Request>();
    const res = http.getResponse<Response>();
    const header = req.headers[REQUEST_ID_HEADER];
    const correlationId =
      currentCorrelationId() ??
      req.correlationId ??
      newCorrelationId(typeof header === 'string' ? header : undefined);
    const message =
      exception instanceof HttpException &&
      typeof exception.message === 'string' &&
      exception.message !== ''
        ? exception.message
        : 'Authentication required';

    res.setHeader(
      'WWW-Authenticate',
      `Bearer resource_metadata="${trimSlash(this.config.MCP_PUBLIC_URL)}/.well-known/oauth-protected-resource"`,
    );
    res.setHeader(REQUEST_ID_HEADER, correlationId);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(401).json({
      error: { code: 'unauthenticated', message, correlationId },
    });
  }
}
