// The API client routes (X-S08): their permission markers, the Idempotency-Key they need, and their status codes.
import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../authz/decorators';
import { ApiClientsController } from './api-clients.controller';
import type { ApiClientsService } from './api-clients.service';

const proto = ApiClientsController.prototype;
const metadata = (key: string, handler: object): unknown => Reflect.getMetadata(key, handler);

describe('ApiClientsController', () => {
  it('H1 routes carry their permissions', () => {
    expect(metadata(CAN_KEY, proto.list)).toBe('integrations.api_clients.read');
    expect(metadata(CAN_KEY, proto.create)).toBe('integrations.api_clients.write');
    expect(metadata(CAN_KEY, proto.revoke)).toBe('integrations.api_clients.write');
  });

  it('H2 writes need an Idempotency-Key', async () => {
    const service = { create: vi.fn(), revokeCommand: vi.fn() };
    const controller = new ApiClientsController(service as unknown as ApiClientsService);
    const body = { name: 'Website leads', permissionKeys: ['crm.lead.write'], expiresAt: null };
    await expect(async () => controller.create(undefined, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(async () =>
      controller.revoke('66666666-6666-4666-8666-666666666666', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.create).not.toHaveBeenCalled();
    expect(service.revokeCommand).not.toHaveBeenCalled();
  });

  it('H3 create answers 201, revoke 200', () => {
    expect(metadata(HTTP_CODE_METADATA, proto.create)).toBe(201);
    expect(metadata(HTTP_CODE_METADATA, proto.revoke)).toBe(200);
  });
});
