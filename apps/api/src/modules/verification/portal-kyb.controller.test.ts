import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import type { PortalKybResponse, PortalKybUploadResponse } from '@bos/contracts';
import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { PortalKybController } from './portal-kyb.controller';
import { PortalKybService } from './portal-kyb.service';

const ID = randomUUID();
const VERSION = randomUUID();
const view: PortalKybResponse = {
  status: 'submitted',
  checklist: [
    {
      key: 'registration_certificate',
      required: true,
      status: 'provided',
      documentId: ID,
      expiresOn: null,
      rejectionReason: null,
    },
  ],
  documents: [
    {
      documentId: ID,
      documentVersionId: VERSION,
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      uploadedAt: '2026-12-29T08:00:00.000Z',
      status: 'clean',
      reviewStatus: 'provided',
      rejectionReason: null,
    },
  ],
  decisionNote: null,
};
const uploaded: PortalKybUploadResponse = {
  documentId: ID,
  versionId: VERSION,
  docType: 'pan_vat_certificate',
  filename: 'pan.pdf',
  uploadedAt: '2026-12-29T08:00:00.000Z',
  status: 'quarantined',
  caseStatus: 'submitted',
  resetForReverification: true,
};

const service = {
  get: vi.fn(),
  file: vi.fn(),
  upload: vi.fn(),
};

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [PortalKybController],
    providers: [{ provide: PortalKybService, useValue: service }],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  vi.resetAllMocks();
  service.get.mockResolvedValue(view);
  service.file.mockResolvedValue({
    stream: Readable.from([Buffer.from('cross-tenant')]),
    filename: 'certificate.pdf',
    mime: 'application/pdf',
    size: 12,
  });
  service.upload.mockResolvedValue(uploaded);
});

describe('route policy', () => {
  const proto = PortalKybController.prototype as unknown as Record<string, object>;

  it('requires portal.users.manage on every route', () => {
    for (const method of ['get', 'file', 'upload']) {
      expect(Reflect.getMetadata(CAN_KEY, proto[method]!), method).toBe('portal.users.manage');
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, proto[method]!), method).toBeUndefined();
    }
  });
});

describe('GET /v1/portal/kyb', () => {
  it('answers the caller’s KYB view', async () => {
    const res = await request(baseUrl).get('/v1/portal/kyb');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual(view);
    expect(service.get).toHaveBeenCalledTimes(1);
  });
});

describe('GET /v1/portal/kyb/documents/:documentId/file', () => {
  const download = (url: string) =>
    request(baseUrl)
      .get(url)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (d: Buffer) => chunks.push(d));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

  it('streams the file with safe download headers', async () => {
    const res = await download(`/v1/portal/kyb/documents/${ID}/file`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('attachment; filename="certificate.pdf"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-length']).toBe('12');
    expect((res.body as Buffer).toString()).toBe('cross-tenant');
    expect(service.file).toHaveBeenCalledWith(ID);
  });

  it('answers 404 with the standard error body', async () => {
    service.file.mockRejectedValue(
      new NotFoundException({ code: 'not_found', message: 'Document not found' }),
    );
    const res = await request(baseUrl).get(`/v1/portal/kyb/documents/${ID}/file`);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: 'not_found', message: 'Document not found' } });
  });
});

describe('POST /v1/portal/kyb/documents', () => {
  const upload = () =>
    request(baseUrl)
      .post('/v1/portal/kyb/documents')
      .query({ docType: 'pan_vat_certificate' })
      .set('content-type', 'application/pdf')
      .set('x-file-name', encodeURIComponent('pan.pdf'))
      .send(Buffer.from('%PDF-1.4'));

  it('passes the doc type and file metadata to the service and answers 201', async () => {
    const res = await upload();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual(uploaded);
    const call = service.upload.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).toMatchObject({
      docType: 'pan_vat_certificate',
      filename: 'pan.pdf',
      contentType: 'application/pdf',
      sizeBytes: 8,
    });
    expect(call.stream).toBeDefined();
  });

  it('is 400 for a missing, unknown or repeated docType before calling the service', async () => {
    for (const query of [{}, { docType: 'pan_certificate' }, { docType: 'other', x: '1' }]) {
      const res = await request(baseUrl)
        .post('/v1/portal/kyb/documents')
        .query(query)
        .set('content-type', 'application/pdf')
        .set('x-file-name', encodeURIComponent('pan.pdf'))
        .send(Buffer.from('%PDF-1.4'));
      expect(res.status, JSON.stringify(query)).toBe(400);
    }
    const repeated = await request(baseUrl)
      .post('/v1/portal/kyb/documents?docType=other&docType=other')
      .set('content-type', 'application/pdf')
      .set('x-file-name', encodeURIComponent('pan.pdf'))
      .send(Buffer.from('%PDF-1.4'));
    expect(repeated.status).toBe(400);
    expect(service.upload).not.toHaveBeenCalled();
  });

  it('is 400 for a missing or malformed x-file-name and never reads the upload', async () => {
    for (const header of [undefined, '%E0%A4%A', encodeURIComponent('../dead')]) {
      const req = request(baseUrl)
        .post('/v1/portal/kyb/documents')
        .query({ docType: 'other' })
        .set('content-type', 'application/pdf');
      if (header !== undefined) req.set('x-file-name', header);
      expect((await req.send(Buffer.from('%PDF-1.4'))).status).toBe(400);
    }
    expect(service.upload).not.toHaveBeenCalled();
  });

  it('refuses a JSON or form body, whose parser already consumed the stream', async () => {
    const res = await request(baseUrl)
      .post('/v1/portal/kyb/documents')
      .query({ docType: 'other' })
      .set('x-file-name', encodeURIComponent('x.pdf'))
      .send({ filename: 'x.pdf' });
    expect(res.status).toBe(415);
    expect(service.upload).not.toHaveBeenCalled();
  });
});
