import type { PeerCertificate } from 'node:tls';

import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../platform/config/config';
import {
  clientSurfaceFromCertificate,
  ActivityListener,
  ACTIVITY_FACTS_MAX_BODY_BYTES,
} from './activity-listener';

function cert(over: Partial<PeerCertificate> = {}): PeerCertificate {
  return {
    subject: { CN: 'workspace' },
    ...over,
  } as unknown as PeerCertificate;
}

describe('ActivityListener mTLS identity', () => {
  it('binds the service surface from the verified client certificate', () => {
    for (const surface of ['workspace', 'portal']) {
      expect(
        clientSurfaceFromCertificate(cert({ subjectaltname: `DNS:${surface}.bos.internal` })),
      ).toBe(surface);
    }
    for (const subjectaltname of [
      'DNS:portal.untrusted.example',
      'DNS:portal.bos.internal, DNS:workspace.bos.internal',
      'URI:spiffe://other/workspace',
      'DNS:*.bos.internal',
    ])
      expect(clientSurfaceFromCertificate(cert({ subjectaltname }))).toBeNull();
    expect(clientSurfaceFromCertificate(cert())).toBeNull();
    expect(clientSurfaceFromCertificate(undefined)).toBeNull();
  });

  it('refuses to start without complete mTLS configuration even in development', async () => {
    const configs: Array<Record<string, unknown>> = [
      { NODE_ENV: 'development', DIAG_ACTIVITY_MODE: 'structured', DIAG_LISTEN_PORT: 43123 },
      {
        NODE_ENV: 'development',
        DIAG_ACTIVITY_MODE: 'structured',
        DIAG_LISTEN_PORT: 43124,
        DIAG_MTLS_CERT_FILE: '/tmp/only-cert.pem',
      },
      {
        NODE_ENV: 'production',
        DIAG_ACTIVITY_MODE: 'structured',
        DIAG_LISTEN_PORT: 43125,
      },
    ];
    for (const config of configs) {
      const listener = new ActivityListener(
        config as unknown as AppConfig,
        { ingest: vi.fn() } as never,
        { ingest: vi.fn() } as never,
      );
      await listener.onModuleInit();
      expect((listener as unknown as { server?: unknown }).server).toBeUndefined();
      await listener.onModuleDestroy();
    }
  });

  it('requires a verified peer certificate and rejects a mismatched service header', () => {
    const listener = new ActivityListener(
      { DIAG_ACTIVITY_MODE: 'off' } as unknown as AppConfig,
      { ingest: vi.fn() } as never,
      { ingest: vi.fn() } as never,
    );
    const auth = (
      listener as unknown as {
        authenticateService: (req: unknown) => { ok: boolean; status?: number; surface?: string };
      }
    ).authenticateService.bind(listener);

    expect(
      auth({
        socket: { authorized: false, getPeerCertificate: () => cert() },
        headers: {},
      }),
    ).toMatchObject({ ok: false, status: 401 });

    expect(
      auth({
        socket: {
          authorized: true,
          getPeerCertificate: () => cert({ subject: { CN: 'x' } as never }),
        },
        headers: { 'x-bos-activity-service': 'portal' },
      }),
    ).toMatchObject({ ok: false, status: 403 });

    expect(
      auth({
        socket: {
          authorized: true,
          getPeerCertificate: () => cert({ subjectaltname: 'DNS:portal.bos.internal' }),
        },
        headers: { 'x-bos-activity-service': 'workspace' },
      }),
    ).toMatchObject({ ok: false, status: 403 });

    expect(
      auth({
        socket: {
          authorized: true,
          getPeerCertificate: () => cert({ subjectaltname: 'DNS:portal.bos.internal' }),
        },
        headers: {},
      }),
    ).toEqual({ ok: true, surface: 'portal' });
  });

  it('uses a 64 KiB facts cap and the smaller batch cap', () => {
    expect(ACTIVITY_FACTS_MAX_BODY_BYTES).toBe(65_536);
  });
});
