import 'reflect-metadata';

import type { Server } from 'node:http';

import { ErrorBodySchema } from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  type INestApplication,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { configureApp } from './app.setup';

@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: { text?: string }): { length: number } {
    return { length: body.text?.length ?? 0 };
  }

  @Get('ip')
  ip(@Req() req: Request): { ip: string | undefined } {
    return { ip: req.ip };
  }
}

@Controller('v1/gl/rule-sets')
class RuleSetsEchoController {
  @Put(':id/rules')
  save(@Param('id') id: string, @Body() body: { text?: string }): { id: string; length: number } {
    return { id, length: body.text?.length ?? 0 };
  }
}

describe('configureApp', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
  });

  async function start(): Promise<Server> {
    const moduleRef = await Test.createTestingModule({
      controllers: [EchoController, RuleSetsEchoController],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    return app.getHttpServer() as Server;
  }

  it('accepts a JSON body under 16kb', async () => {
    const res = await request(await start())
      .post('/echo')
      .send({ text: 'a'.repeat(8_000) })
      .expect(201);
    expect(res.body).toEqual({ length: 8_000 });
  });

  it('rejects a JSON body over 16kb with 413 in the ErrorBody shape, reusing a valid x-request-id', async () => {
    const res = await request(await start())
      .post('/echo')
      .set('x-request-id', 'client-req-12345')
      .send({ text: 'a'.repeat(20_000) })
      .expect(413);
    expect(ErrorBodySchema.parse(res.body).error).toMatchObject({
      code: 'payload_too_large',
      correlationId: 'client-req-12345',
    });
    expect(res.headers['x-request-id']).toBe('client-req-12345');
  });

  it('generates a correlation id when the header is missing or invalid', async () => {
    const res = await request(await start())
      .post('/echo')
      .set('x-request-id', 'bad id!')
      .send({ text: 'a'.repeat(20_000) })
      .expect(413);
    expect(ErrorBodySchema.parse(res.body).error.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('answers malformed JSON with 400 bad_request in the ErrorBody shape', async () => {
    const res = await request(await start())
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"text": ')
      .expect(400);
    expect(ErrorBodySchema.parse(res.body).error.code).toBe('bad_request');
  });

  it('rejects an urlencoded body over 16kb with 413', async () => {
    await request(await start())
      .post('/echo')
      .type('form')
      .send(`text=${'a'.repeat(20_000)}`)
      .expect(413);
  });

  it('sets no global prefix and hides x-powered-by', async () => {
    const res = await request(await start())
      .post('/echo')
      .send({ text: 'x' })
      .expect(201);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  describe('trust proxy = 1 (one Caddy hop that sends X-Forwarded-For as {client_ip})', () => {
    it('takes the visitor IP Caddy forwards', async () => {
      const res = await request(await start())
        .get('/echo/ip')
        .set('x-forwarded-for', '203.0.113.7')
        .expect(200);
      expect(res.body).toEqual({ ip: '203.0.113.7' });
    });

    it('ignores a spoofed leftmost entry and takes the rightmost one', async () => {
      const res = await request(await start())
        .get('/echo/ip')
        .set('x-forwarded-for', '198.51.100.99, 203.0.113.7')
        .expect(200);
      expect(res.body).toEqual({ ip: '203.0.113.7' });
    });

    it('falls back to the direct peer when there is no X-Forwarded-For', async () => {
      const res = await request(await start())
        .get('/echo/ip')
        .expect(200);
      expect(['127.0.0.1', '::ffff:127.0.0.1', '::1']).toContain((res.body as { ip: string }).ip);
    });
  });

  describe('posting rule-set PUT body limit', () => {
    const id = '11111111-1111-4111-8111-111111111111';

    it('accepts a 45kb JSON body on PUT /v1/gl/rule-sets/:id/rules', async () => {
      const res = await request(await start())
        .put(`/v1/gl/rule-sets/${id}/rules`)
        .send({ text: 'a'.repeat(45_000) })
        .expect(200);
      expect(res.body).toEqual({ id, length: 45_000 });
    });

    it('rejects a body over 256kb on PUT /v1/gl/rule-sets/:id/rules with 413', async () => {
      const res = await request(await start())
        .put(`/v1/gl/rule-sets/${id}/rules`)
        .send({ text: 'a'.repeat(270_000) })
        .expect(413);
      expect(ErrorBodySchema.parse(res.body).error).toMatchObject({
        code: 'payload_too_large',
        message: 'Request body exceeds 256kb',
      });
    });
  });
});
