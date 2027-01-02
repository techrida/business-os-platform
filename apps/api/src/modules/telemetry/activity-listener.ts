// Dedicated private internal HTTP(S) listener for BFF -> API diagnostics ingestion.
// Never registered on the ordinary Nest/Express API router, never @Public(), never behind Caddy,
// and never runs TenancyInterceptor or business PG_POOL queries on warm batches.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { PeerCertificate } from 'node:tls';

import { ACTIVITY_MAX_ENVELOPE_BYTES, type ActivitySurface } from '@bos/contracts/constants';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';
import { ActivityFactsService } from './activity-facts.service';
import { ActivityService } from './activity.service';

export const ACTIVITY_BATCHES_PATH = '/internal/activity/v1/batches';
export const ACTIVITY_FACTS_PATH = '/internal/activity/v1/facts';
export const ACTIVITY_FACTS_MAX_BODY_BYTES = 64 * 1024;

// Each environment has its own issuing CA. Require one exact DNS subject alternative
// name. Never infer a service from a common name, organization, suffix or request header.
export function clientSurfaceFromCertificate(
  cert: PeerCertificate | undefined,
): ActivitySurface | null {
  switch (cert?.subjectaltname?.toLowerCase()) {
    case 'dns:workspace.bos.internal':
      return 'workspace';
    case 'dns:portal.bos.internal':
      return 'portal';
    default:
      return null;
  }
}

function headerValue(header: string | string[] | undefined): string | undefined {
  if (typeof header === 'string') return header.trim();
  if (Array.isArray(header) && header.length === 1) return header[0]?.trim();
  return undefined;
}

@Injectable()
export class ActivityListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityListener.name);
  private server: http.Server | https.Server | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly activity: ActivityService,
    @Optional() private readonly facts?: ActivityFactsService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.DIAG_ACTIVITY_MODE === 'off') return;
    const port = this.config.DIAG_LISTEN_PORT;
    if (!port) {
      this.logger.warn('DIAG_ACTIVITY_MODE enabled without DIAG_LISTEN_PORT; listener stays off');
      return;
    }
    const host = this.config.DIAG_LISTEN_HOST ?? '127.0.0.1';
    const certFile = this.config.DIAG_MTLS_CERT_FILE;
    const keyFile = this.config.DIAG_MTLS_KEY_FILE;
    const caFile = this.config.DIAG_MTLS_CA_FILE;
    const anyTls = Boolean(certFile || keyFile || caFile);
    const hasTls = Boolean(certFile && keyFile && caFile);

    if (!hasTls) {
      this.logger.error(
        anyTls
          ? 'Refusing diagnostics listener: incomplete mTLS certificate configuration'
          : 'Refusing diagnostics listener: mTLS certificate configuration is required',
      );
      return;
    }

    let httpsOptions: https.ServerOptions;
    try {
      httpsOptions = {
        cert: readFileSync(certFile!),
        key: readFileSync(keyFile!),
        ca: readFileSync(caFile!),
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      };
    } catch {
      this.logger.error('Refusing diagnostics listener: could not load mTLS material');
      return;
    }

    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      void this.handleRequest(req, res).catch(() => {
        if (!res.headersSent) {
          this.reply(res, 500, { error: 'internal_error' });
        } else {
          res.destroy();
        }
      });
    };

    this.server = https.createServer(httpsOptions, handler);
    this.server.headersTimeout = 5_000;
    this.server.requestTimeout = 5_000;
    (this.server as https.Server).once('tlsClientError', () => {
      // Handshake rejections are expected from unauthorized callers; never log certificate material.
    });

    const server = this.server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
      });
    } catch (err) {
      this.server = undefined;
      server.close();
      throw err;
    }
    this.logger.log(`Diagnostics private listener bound on ${host}:${port} (mTLS=true)`);
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(() => {
        (srv as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        finish();
      }, 2_000);
      timer.unref?.();
      srv.close(() => {
        clearTimeout(timer);
        finish();
      });
      (srv as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.();
    });
  }

  private reply(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    const buf = Buffer.from(JSON.stringify(body), 'utf8');
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': String(buf.byteLength),
      'cache-control': 'no-store',
    });
    res.end(buf);
  }

  private authenticateService(
    req: http.IncomingMessage,
  ): { ok: true; surface: ActivitySurface } | { ok: false; status: number; error: string } {
    const socket = req.socket as unknown as {
      authorized?: boolean;
      getPeerCertificate?: () => PeerCertificate;
    };
    if (!socket.authorized) {
      return { ok: false, status: 401, error: 'mtls_required' };
    }
    const cert = socket.getPeerCertificate?.();
    const certSurface = clientSurfaceFromCertificate(cert);
    if (!certSurface) {
      return { ok: false, status: 403, error: 'unverified_service_identity' };
    }
    const header = headerValue(req.headers['x-bos-activity-service']);
    if (header !== undefined && header !== certSurface) {
      return { ok: false, status: 403, error: 'service_mismatch' };
    }
    return { ok: true, surface: certSurface };
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      this.reply(res, 404, { error: 'not_found' });
      return;
    }
    const path = req.url ?? '';
    const isBatch = path === ACTIVITY_BATCHES_PATH;
    const isFacts = path === ACTIVITY_FACTS_PATH;
    if (!isBatch && !isFacts) {
      this.reply(res, 404, { error: 'not_found' });
      return;
    }
    const maxBytes = isFacts ? ACTIVITY_FACTS_MAX_BODY_BYTES : ACTIVITY_MAX_ENVELOPE_BYTES;

    const auth = this.authenticateService(req);
    if (!auth.ok) {
      this.reply(res, auth.status, { error: auth.error });
      return;
    }

    const contentType = headerValue(req.headers['content-type']) ?? '';
    if (contentType.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      this.reply(res, 415, { error: 'unsupported_media_type' });
      return;
    }
    if (req.headers['content-encoding']) {
      this.reply(res, 415, { error: 'encoding_not_supported' });
      return;
    }
    const declaredRaw = headerValue(req.headers['content-length']);
    if (declaredRaw !== undefined) {
      const declared = Number(declaredRaw);
      if (!Number.isFinite(declared) || declared < 0) {
        this.reply(res, 400, { error: 'invalid_content_length' });
        return;
      }
      if (declared > maxBytes) {
        this.reply(res, 413, { error: 'payload_too_large' });
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += buf.byteLength;
        if (total > maxBytes) {
          this.reply(res, 413, { error: 'payload_too_large' });
          res.once('finish', () => req.destroy());
          return;
        }
        chunks.push(buf);
      }
    } catch {
      this.reply(res, 400, { error: 'read_failed' });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      this.reply(res, 400, { error: 'invalid_json' });
      return;
    }

    if (isFacts && !this.facts) {
      this.reply(res, 503, { error: 'facts_unavailable' });
      return;
    }
    const out = isFacts
      ? await this.facts!.ingest(parsed, auth.surface)
      : await this.activity.ingest(parsed, auth.surface);
    this.reply(res, out.status, out.body);
  }
}
