// The integrations routes (unit X-S06): adapters, connections, "test connection", the call log and retry. Reading
// needs integrations.connections.read, changing needs .write (Founder by default). The service scopes every query to
// the caller's entity, so another tenant's or entity's id answers 404.
import type {
  ConnectionTestResultDto,
  IntegrationAdapterInfoDto,
  IntegrationCallDto,
  IntegrationConnectionDto,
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
} from '@nestjs/common';

import { Can } from '../authz/decorators';
import { IntegrationsCaller } from './integrations.caller';
import { IntegrationsService } from './integrations.service';

@Controller('v1/integrations')
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly caller: IntegrationsCaller,
  ) {}

  @Get('adapters')
  @Can('integrations.connections.read')
  listAdapters(): { items: IntegrationAdapterInfoDto[] } {
    throw new Error('not implemented');
  }

  @Get('connections')
  @Can('integrations.connections.read')
  listConnections(): Promise<{ items: IntegrationConnectionDto[] }> {
    throw new Error('not implemented');
  }

  @Post('connections')
  @Can('integrations.connections.write')
  createConnection(
    @Headers('idempotency-key') _idempotencyKey: string | undefined,
    @Body() _body: unknown,
  ): Promise<IntegrationConnectionDto> {
    throw new Error('not implemented');
  }

  @Patch('connections/:id')
  @Can('integrations.connections.write')
  updateConnection(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _idempotencyKey: string | undefined,
    @Body() _body: unknown,
  ): Promise<IntegrationConnectionDto> {
    throw new Error('not implemented');
  }

  @Post('connections/:id/test')
  @HttpCode(200)
  @Can('integrations.connections.write')
  testConnection(@Param('id', ParseUUIDPipe) _id: string): Promise<ConnectionTestResultDto> {
    throw new Error('not implemented');
  }

  @Get('connections/:id/calls')
  @Can('integrations.connections.read')
  listCalls(
    @Param('id', ParseUUIDPipe) _id: string,
    @Query() _query: unknown,
  ): Promise<{ items: IntegrationCallDto[]; total: number }> {
    throw new Error('not implemented');
  }

  @Post('calls/:id/retry')
  @HttpCode(200)
  @Can('integrations.connections.write')
  retryCall(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _idempotencyKey: string | undefined,
  ): Promise<IntegrationCallDto> {
    throw new Error('not implemented');
  }
}
