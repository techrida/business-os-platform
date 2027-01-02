import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

import type { ActivityIngestEnvelope } from '@bos/contracts';

import type { ActivityTransport } from './activity-forward';

export interface ActivityTransportConfig {
  ingestUrl: string;
  mtlsCertFile?: string | undefined;
  mtlsKeyFile?: string | undefined;
  mtlsCaFile?: string | undefined;
  timeoutMs?: number;
}

/**
 * Sends verified ActivityIngestEnvelopes to the API's private internal listener
 * (`/internal/activity/v1/batches`). Supports mutual TLS when cert/key/CA files are provided.
 * Never carries the user's OIDC access token.
 */
export function createActivityTransport(cfg: ActivityTransportConfig): ActivityTransport {
  const target = new URL('/internal/activity/v1/batches', cfg.ingestUrl);
  const isHttps = target.protocol === 'https:';
  const timeoutMs = cfg.timeoutMs ?? 2_000;

  const tlsOptions: https.AgentOptions =
    isHttps && cfg.mtlsCertFile && cfg.mtlsKeyFile && cfg.mtlsCaFile
      ? {
          cert: readFileSync(cfg.mtlsCertFile),
          key: readFileSync(cfg.mtlsKeyFile),
          ca: readFileSync(cfg.mtlsCaFile),
          rejectUnauthorized: true,
        }
      : {};

  const agent = isHttps
    ? new https.Agent({ keepAlive: true, maxSockets: 8, ...tlsOptions })
    : new http.Agent({ keepAlive: true, maxSockets: 8 });

  return {
    send(envelope: ActivityIngestEnvelope): Promise<{ status: number; body: Record<string, unknown> }> {
      const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
      return new Promise((resolve, reject) => {
        const mod = isHttps ? https : http;
        const req = mod.request(
          target,
          {
            method: 'POST',
            agent,
            timeout: timeoutMs,
            headers: {
              'content-type': 'application/json',
              'content-length': String(payload.byteLength),
              'x-bos-activity-service': envelope.service,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              const raw = Buffer.concat(chunks).toString('utf8');
              let body: Record<string, unknown> = {};
              try {
                body = JSON.parse(raw) as Record<string, unknown>;
              } catch {
                body = { error: 'invalid_upstream_response' };
              }
              resolve({ status: res.statusCode ?? 502, body });
            });
          },
        );
        req.on('timeout', () => {
          req.destroy(new Error('activity_transport_timeout'));
        });
        req.on('error', reject);
        req.end(payload);
      });
    },
  };
}
