// HTTP routes of API clients (X-S08). Thin: parsing here, the rules in ApiClientsService. The screen is X-S09.
import {
  type ApiClientCreatedDto,
  type ApiClientDto,
  CreateApiClientBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { parseOr400 } from '../../modules/approvals/approvals.controller';
import { requireIdempotencyKey } from '../../modules/customers/customers.types';
import { Can } from '../authz/decorators';
import { requestTx } from '../db/tx';
import { ApiClientsService } from './api-clients.service';

@Controller('v1/api-clients')
export class ApiClientsController {
  constructor(private readonly clients: ApiClientsService) {}

  /** 200 with every client of the acting company, newest first. Never a secret. */
  @Get()
  @Can('integrations.api_clients.read')
  async list(): Promise<{ items: ApiClientDto[] }> {
    const { scope } = requestTx();
    return { items: await this.clients.list(scope) };
  }

  /** 201 with the client and its secret, shown once. 400 bad body or no Idempotency-Key; 409 repeated key; 422; 503. */
  @Post()
  @HttpCode(201)
  @Can('integrations.api_clients.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ApiClientCreatedDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    const body = parseOr400(CreateApiClientBodySchema, raw);
    const { scope, actor } = requestTx();
    return this.clients.create(scope, actor, idempotencyKey, body);
  }

  /** 200 with the revoked client. 404 unknown id or another company's; 409 not active. */
  @Post(':id/revoke')
  @HttpCode(200)
  @Can('integrations.api_clients.write')
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<ApiClientDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    const { scope, actor } = requestTx();
    return this.clients.revokeCommand(scope, actor, idempotencyKey, id);
  }
}
