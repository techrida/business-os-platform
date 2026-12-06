// POST /v1/integrations/inbound/:adapterKey/:connectionId: messages an outside system sends us. @Public because the
// provider holds no user token; the adapter's own signature check is the authentication. Nothing about the caller is
// trusted until verify returns a message.
import {
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';

import { Public } from '../auth/public.decorator';
import { AdapterRegistry } from './adapter-registry';
import { InboundOwnerLookup } from './inbound-owner.lookup';
import { IntegrationsService } from './integrations.service';

type HookRequest = RawBodyRequest<IncomingMessage & { body?: unknown }>;

@Controller('v1/integrations')
export class IntegrationsInboundController {
  constructor(
    private readonly registry: AdapterRegistry,
    private readonly owners: InboundOwnerLookup,
    private readonly integrations: IntegrationsService,
  ) {}

  @Public()
  @Post('inbound/:adapterKey/:connectionId')
  @HttpCode(204)
  receive(
    @Param('adapterKey') _adapterKey: string,
    @Param('connectionId', ParseUUIDPipe) _connectionId: string,
    @Req() _req: HookRequest,
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
