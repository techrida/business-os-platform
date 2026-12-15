import 'reflect-metadata';

import { BadRequestException, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY, PUBLIC_API_KEY } from '../../../platform/authz/decorators';
import { PublicLeadsController } from './public-leads.controller';
import { PublicLeadsService } from './public-leads.service';

const bodyOf = (suffix: string) => ({
  companyName: `Acme ${suffix}`,
  contactName: 'Ram',
  email: `ram-${suffix}@acme.test`,
});

describe('POST /v1/public/leads', () => {
  const service = {
    create: vi
      .fn()
      .mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001', created: true }),
  };
  const controller = new PublicLeadsController(service as unknown as PublicLeadsService);

  it('H1 is a public API route that needs crm.lead.write and answers 201', () => {
    const handler = PublicLeadsController.prototype.create;
    expect(Reflect.getMetadata(PATH_METADATA, PublicLeadsController)).toBe('v1/public/leads');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(CAN_KEY, handler)).toBe('crm.lead.write');
    expect(Reflect.getMetadata(PUBLIC_API_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(201);
  });

  it('H2 no Idempotency-Key is 400 and nothing is recorded', async () => {
    for (const key of [undefined, '']) {
      await expect(
        Promise.resolve().then(() => controller.create(key, bodyOf('h2'))),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        Promise.resolve().then(() => controller.create(key, bodyOf('h2'))),
      ).rejects.toMatchObject({
        message: 'The Idempotency-Key header is required (1-200 printable characters)',
      });
    }
    expect(service.create).not.toHaveBeenCalled();
  });

  it('H3 a body without email and phone is 400', async () => {
    await expect(
      Promise.resolve().then(() =>
        controller.create('k', { companyName: 'Acme', contactName: 'Ram' }),
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('email: an email or a phone number is required'),
    });
    await expect(
      Promise.resolve().then(() => controller.create('k', { ...bodyOf('h3'), extra: 1 })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('H4 a valid request reaches the service with the parsed body', async () => {
    const body = bodyOf('h4');
    await expect(controller.create('k-4', body)).resolves.toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      created: true,
    });
    expect(service.create).toHaveBeenCalledOnce();
    expect(service.create).toHaveBeenCalledWith('k-4', body);
  });
});
