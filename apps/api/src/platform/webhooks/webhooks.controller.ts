// The webhook routes (unit X-S04). Reading needs integrations.webhooks.read, changing needs .write and replaying a
// delivery needs .replay; all Founder-only by default. The service scopes every query to the caller's entity, so
// another tenant's or entity's id answers 404.
import type {
  WebhookCreatedDto,
  WebhookDeliveryDto,
  WebhookSubscriptionDto,
  WebhookTestResultDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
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
import { WebhooksService } from './webhooks.service';

@Controller('v1/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @Can('integrations.webhooks.read')
  list(): Promise<{ items: WebhookSubscriptionDto[] }> {
    void this.webhooks;
    throw new Error('not implemented');
  }

  @Post()
  @Can('integrations.webhooks.write')
  create(@Body() body: unknown): Promise<WebhookCreatedDto> {
    void body;
    throw new Error('not implemented');
  }

  @Patch(':id')
  @Can('integrations.webhooks.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<WebhookSubscriptionDto> {
    void id;
    void idempotencyKey;
    void body;
    throw new Error('not implemented');
  }

  @Delete(':id')
  @HttpCode(204)
  @Can('integrations.webhooks.write')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<void> {
    void id;
    void idempotencyKey;
    throw new Error('not implemented');
  }

  @Post(':id/test')
  @HttpCode(200)
  @Can('integrations.webhooks.write')
  sendTest(@Param('id', ParseUUIDPipe) id: string): Promise<WebhookTestResultDto> {
    void id;
    throw new Error('not implemented');
  }

  @Get(':id/deliveries')
  @Can('integrations.webhooks.read')
  listDeliveries(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<{ items: WebhookDeliveryDto[]; total: number }> {
    void id;
    void query;
    throw new Error('not implemented');
  }

  @Post('deliveries/:id/replay')
  @HttpCode(201)
  @Can('integrations.webhooks.replay')
  replay(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<WebhookDeliveryDto> {
    void id;
    void idempotencyKey;
    throw new Error('not implemented');
  }
}
