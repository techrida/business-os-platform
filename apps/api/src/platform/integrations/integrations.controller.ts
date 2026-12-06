// The integrations routes (unit X-S06): adapters, connections, "test connection", the call log and retry. Reading
// needs integrations.connections.read, changing needs .write (Founder by default). The service scopes every query to
// the caller's entity, so another tenant's or entity's id answers 404.
import {
  type ConnectionTestResultDto,
  CreateConnectionBodySchema,
  type IntegrationAdapterInfoDto,
  type IntegrationCallDto,
  type IntegrationConnectionDto,
  ListIntegrationCallsQuerySchema,
  UpdateConnectionBodySchema,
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

import { parseOr400 } from '../../modules/approvals/approvals.controller';
import { requireIdempotencyKey } from '../../modules/customers/customers.types';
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
    return { items: this.integrations.listAdapters() };
  }

  @Get('connections')
  @Can('integrations.connections.read')
  async listConnections(): Promise<{ items: IntegrationConnectionDto[] }> {
    return { items: await this.integrations.listConnections(this.caller.current().scope) };
  }

  @Post('connections')
  @HttpCode(201)
  @Can('integrations.connections.write')
  createConnection(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<IntegrationConnectionDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const parsed = parseOr400(CreateConnectionBodySchema, body);
    const { scope, actor } = this.caller.current();
    return this.integrations.command(
      scope,
      actor,
      'integrations.connection.create',
      key,
      parsed,
      201,
      (tx) => this.integrations.createConnection(tx, parsed, actor.id),
    );
  }

  @Patch('connections/:id')
  @Can('integrations.connections.write')
  updateConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<IntegrationConnectionDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const parsed = parseOr400(UpdateConnectionBodySchema, body);
    const { scope, actor } = this.caller.current();
    return this.integrations.command(
      scope,
      actor,
      'integrations.connection.update',
      key,
      { id, ...parsed },
      200,
      (tx) => this.integrations.updateConnection(tx, id, parsed),
    );
  }

  /** No Idempotency-Key: repeating a test only tests again, and a stored answer would be stale. */
  @Post('connections/:id/test')
  @HttpCode(200)
  @Can('integrations.connections.write')
  testConnection(@Param('id', ParseUUIDPipe) id: string): Promise<ConnectionTestResultDto> {
    const { scope, actor } = this.caller.current();
    return this.integrations.testConnection(scope, actor, id);
  }

  @Get('connections/:id/calls')
  @Can('integrations.connections.read')
  listCalls(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<{ items: IntegrationCallDto[]; total: number }> {
    const parsed = parseOr400(ListIntegrationCallsQuerySchema, query);
    return this.integrations.listCalls(this.caller.current().scope, id, parsed);
  }

  @Post('calls/:id/retry')
  @HttpCode(200)
  @Can('integrations.connections.write')
  retryCall(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<IntegrationCallDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { scope, actor } = this.caller.current();
    return this.integrations.command(
      scope,
      actor,
      'integrations.call.retry',
      key,
      { id },
      200,
      (tx) => this.integrations.retryCall(tx, id),
    );
  }
}
