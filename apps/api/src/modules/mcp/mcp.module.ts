import { Module } from '@nestjs/common';

import { CoreConfig } from '../../platform/config/config';
import { McpController } from './mcp.controller';
import { McpOAuthController, McpWellKnownController } from './mcp.oauth.controller';
import { McpOAuthExceptionFilter } from './mcp-oauth.filter';
import { McpOAuthService } from './mcp.oauth.service';
import { McpServerService, MCP_FETCH } from './mcp.server.service';
import {
  FallbackMcpStateStore,
  MCP_STATE_STORE,
  MemoryMcpStateStore,
  ValkeyMcpStateStore,
} from './mcp.state-store';
import { McpUnauthorizedFilter } from './mcp-unauthorized.filter';

@Module({
  controllers: [McpController, McpOAuthController, McpWellKnownController],
  providers: [
    McpOAuthService,
    McpServerService,
    {
      // A fresh wrapper keeps vi.stubGlobal('fetch', ...) working in unit and integration tests.
      provide: MCP_FETCH,
      useFactory: () => (input: string, init?: RequestInit) => fetch(input, init),
    },
    {
      // Valkey shared across API replicas, with the bounded TTL map as a local fallback.
      provide: MCP_STATE_STORE,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) =>
        new FallbackMcpStateStore(new ValkeyMcpStateStore(config), new MemoryMcpStateStore()),
    },
    McpUnauthorizedFilter,
    McpOAuthExceptionFilter,
  ],
})
export class McpModule {}
