// Dedicated private internal HTTP(S) listener for BFF -> API diagnostics ingestion.
// Never registered on the ordinary Nest/Express API router, never @Public(), never behind Caddy,
// and never runs TenancyInterceptor or business PG_POOL queries on warm batches.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

import { ACTIVITY_MAX_ENVELOPE_BYTES } from '@bos/contracts/constants';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';
import { ActivityService } from './activity.service';

@Injectable()
export class ActivityListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityListener.name);
  private server: http.Server | https.Server | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly activity: ActivityService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.DIAG_ACTIVITY_MODE === 'off') return;
    const port = this.config.DIAG_LISTEN_PORT;
    if (!port) {
      this.logger.warn('DIAG_ACTIVITY_MODE enabled without DIAG_LISTEN_PORT; listener stays off');
      return;
    }
    const host = this.config.DIAG_LISTEN_HOST ?? '127.0.0.1';
    const hasTls =
      Boolean(this.config.DIAG_MTLS_CERT_FILE) &&
      Boolean(this.config.DIAG_MTLS_KEY_FILE) &&
      Boolean(this.config.DIAG_MTLS_CA_FILE);

    if (this.config.NODE_ENV === 'production' && !hasTls) {
      this.logger.error('Refusing to start production diagnostics listener without mTLS certs');
      return;
    }

    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      void this.handleRequest(req, res);
    };

    this.server = hasTls
      ? https.createServer(
          {
            cert: readFileSync(this.config.DIAG_MTLS_CERT_FILE!),
            key: readFileSync(this.config.DIAG_MTLS_KEY_FILE!),
            ca: readFileSync(this.config.DIAG_MTLS_CA_FILE!),
            requestCert: true,
            rejectUnauthorized: true,
          },
          handler,
        )
      : http.createServer(handler);

    this.server.headersTimeout = 5_000;
    this.server.requestTimeout = 5_000;

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, () => resolve());
    });
    this.logger.log(`Diagnostics private listener bound on ${host}:${port} (mTLS=${hasTls})`);
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const reply = (status: number, body: unknown) => {
      const buf = Buffer.from(JSON.stringify(body), 'utf8');
      res.writeHead(status, {
        'content-type': 'application/json',
        'content-length': String(buf.byteLength),
        'cache-control': 'no-store',
      });
      res.end(buf);
    };

    if (req.method !== 'POST' || req.url !== '/internal/activity/v1/batches') {
      reply(404, { error: 'not_found' });
      return;
    }
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      reply(415, { error: 'unsupported_media_type' });
      return;
    }
    if (req.headers['content-encoding']) {
      reply(415, { error: 'encoding_not_supported' });
      return;
    }
    const declared = Number(req.headers['content-length'] ?? '0');
    if (Number.isFinite(declared) && declared > ACTIVITY_MAX_ENVELOPE_BYTES) {
      reply(413, { error: 'payload_too_large' });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += buf.byteLength;
        if (total > ACTIVITY_MAX_ENVELOPE_BYTES) {
          req.destroy();
          reply(413, { error: 'payload_too_large' });
          return;
        }
        chunks.push(buf);
      }
    } catch {
      reply(400, { error: 'read_failed' });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      reply(400, { error: 'invalid_json' });
      return;
    }

    const out = await this.activity.ingest(parsed);
    reply(out.status, out.body);
  }
}
