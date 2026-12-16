import 'reflect-metadata';

import type { Server } from 'node:http';
import { Writable } from 'node:stream';

import {
  Controller,
  Get,
  type INestApplication,
  Module,
  UnprocessableEntityException,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Logger, LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CoreConfig } from '../../platform/config/config';
import { buildLoggerParams } from '../../platform/obs/logger';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';

@Controller('v1')
class KybUnprocessableController {
  @Get('verification-cases/:id/checklist')
  updateChecklist(): never {
    throw new UnprocessableEntityException({
      code: 'expiry_required',
      message: 'tax_clearance needs expiresOn',
    });
  }
}

const lines: string[] = [];
const sink = new Writable({
  write(chunk: Buffer, _encoding, done) {
    lines.push(...chunk.toString().split('\n').filter(Boolean));
    done();
  },
});
const params = buildLoggerParams({ LOG_LEVEL: 'warn' } as unknown as CoreConfig, 'api');

@Module({
  imports: [LoggerModule.forRoot({ ...params, pinoHttp: [params.pinoHttp as object, sink] })],
  controllers: [KybUnprocessableController],
  providers: [{ provide: APP_FILTER, useClass: ErrorBodyFilter }],
})
class KybUnprocessableModule {}

describe('the http.unprocessable log line (serialized by the real logger)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [KybUnprocessableModule],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('writes one safe line with the code, route and correlation id', async () => {
    const from = lines.length;
    const res = await request(app.getHttpServer() as Server).get(
      '/v1/verification-cases/11111111-1111-4111-8111-111111111111/checklist',
    );
    expect(res.status).toBe(422);

    const found = lines
      .slice(from)
      .map((raw) => ({ raw, json: JSON.parse(raw) as Record<string, unknown> }))
      .filter(({ json }) => json.event === 'http.unprocessable');
    expect(found).toHaveLength(1);
    const line = found[0];
    if (line === undefined) throw new Error('no http.unprocessable line');
    expect(line.json).toMatchObject({
      event: 'http.unprocessable',
      status: 422,
      code: 'expiry_required',
      route: '/v1/verification-cases/:id/checklist',
      correlationId: String(res.headers['x-request-id']),
    });
    expect(line.raw).not.toContain('needs expiresOn');
  });
});
