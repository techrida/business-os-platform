// The ZITADEL admin client on its internal route: ZITADEL_API_URL points at ZITADEL's own port (in production
// http://zitadel-api:8080, because the public auth host answers 404 for the admin APIs) and ZITADEL_HOST_HEADER
// names the public host. ZITADEL picks the instance from `Host` and builds URLs from `X-Forwarded-Proto`, so both
// must reach the server as set. fetch (undici) replaces a caller's `Host` with the URL's host, so these tests run
// the real client against a real local HTTP server instead of a fetch stub.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../config/config';
import { ZITADEL_ENDPOINTS, ZitadelAdminClient, ZitadelHttpError } from './zitadel-admin.client';

const PAT = 'internal-route-pat-value';
const PUBLIC_HOST = 'auth.example.com';

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let baseUrl: string;
let seen: Seen[];
let reply: (res: import('node:http').ServerResponse) => void;

beforeEach(async () => {
  seen = [];
  reply = (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ result: [{ id: 'o-1', name: 'Acme [p-1]' }] }));
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      reply(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function client(apiUrl = `${baseUrl}/`): ZitadelAdminClient {
  return new ZitadelAdminClient({
    ZITADEL_API_URL: apiUrl,
    ZITADEL_HOST_HEADER: PUBLIC_HOST,
    ZITADEL_PROVISIONER_TOKEN: PAT,
  } as CoreConfig);
}

describe('ZitadelAdminClient on the internal route (ZITADEL_HOST_HEADER set)', () => {
  const replyEmpty = (res: import('node:http').ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  };

  it('builds the invite link on the public auth host, never the internal address (PROD-U18)', async () => {
    reply = replyEmpty;
    await client().sendInviteCode('u-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({
      userId: 'u-1',
      sendCode: {
        applicationName: 'Business OS',
        urlTemplate: `https://${PUBLIC_HOST}/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true`,
      },
    });
  });

  it('builds the reset link on the public auth host, never the internal address', async () => {
    reply = replyEmpty;
    await client().sendPasswordReset('u-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({
      userId: 'u-1',
      sendLink: {
        notificationType: 'NOTIFICATION_TYPE_Email',
        urlTemplate: `https://${PUBLIC_HOST}/ui/v2/login/password/set?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}`,
      },
    });
  });

  it('reads the login policy as the org on the internal route, with the public Host (PROD-U34)', async () => {
    reply = (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ policy: { forceMfa: true } }));
    };
    await expect(client().signInPolicy('o-1')).resolves.toMatchObject({ forceMfa: true });
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.url).toBe(ZITADEL_ENDPOINTS.orgLoginPolicy);
    expect(seen[0]?.headers.host).toBe(PUBLIC_HOST);
    expect(seen[0]?.headers['x-zitadel-orgid']).toBe('o-1');
  });

  it('keeps both passwords out of a refused password change (PROD-U34)', async () => {
    reply = (res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 'invalid_argument',
          message: 'Password is invalid (COMMAND-3M0fs)',
        }),
      );
    };
    const error = await client()
      .changePassword('u-1', 'old-secret-value', 'new-secret-value')
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ path: ZITADEL_ENDPOINTS.setPassword, status: 400 });
    expect((error as Error).message).not.toMatch(/old-secret-value|new-secret-value/);
    expect((error as Error).message).not.toContain(PAT);
  });

  it('sends the public Host, X-Forwarded-Proto https and the bearer token to the internal address', async () => {
    await expect(client().findOrganizationByName('Acme [p-1]')).resolves.toBe('o-1');

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.headers.host).toBe(PUBLIC_HOST);
    expect(request?.headers['x-forwarded-proto']).toBe('https');
    expect(request?.headers.authorization).toBe(`Bearer ${PAT}`);
    expect(request?.headers['content-type']).toBe('application/json');
    expect(request?.headers['connect-protocol-version']).toBe('1');
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(ZITADEL_ENDPOINTS.listOrganizations);
    expect(JSON.parse(request?.body ?? '')).toEqual({
      queries: [{ nameQuery: { name: 'Acme [p-1]', method: 'TEXT_QUERY_METHOD_EQUALS' } }],
    });
  });

  it('answers a ZITADEL error as ZitadelHttpError with path, status and detail, never the token', async () => {
    reply = (res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'permission_denied', message: 'No matching permissions' }));
    };
    const error = await client()
      .findOrganizationByName('Acme [p-1]')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZitadelHttpError);
    expect(error).toMatchObject({ path: ZITADEL_ENDPOINTS.listOrganizations, status: 403 });
    expect((error as Error).message).toContain('permission_denied No matching permissions');
    expect((error as Error).message).not.toContain(PAT);
  });

  it('names the address, not the token, when ZITADEL cannot be reached', async () => {
    const closed = baseUrl;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // Reopen on a fresh port so afterEach has a server to close; the old port is now refused.
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const error = await client(closed)
      .findOrganizationByName('Acme [p-1]')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(closed);
    expect((error as Error).message).toContain(ZITADEL_ENDPOINTS.listOrganizations);
    expect((error as Error).message).not.toContain(PAT);
  });

  it('stops reading an answer over 4 MiB and names the path, never the token', async () => {
    let written = 0;
    reply = (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = Buffer.alloc(64 * 1024, 0x20);
      // Streams far past the cap; stops once the client hangs up.
      const pump = (): void => {
        while (written < 64 * 1024 * 1024 && !res.destroyed) {
          written += chunk.length;
          if (!res.write(chunk)) return void res.once('drain', pump);
        }
        res.end();
      };
      res.on('error', () => undefined);
      pump();
    };
    const error = await client()
      .findOrganizationByName('Acme [p-1]')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(ZITADEL_ENDPOINTS.listOrganizations);
    expect((error as Error).message).toMatch(/4 MiB/);
    expect((error as Error).message).not.toContain(PAT);
    expect(written).toBeLessThan(64 * 1024 * 1024);
  });

  it('gives up after 10 s when ZITADEL accepts the request but never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let arrived!: () => void;
    const requestArrived = new Promise<void>((resolve) => (arrived = resolve));
    reply = () => arrived(); // never answers

    const outcome = client()
      .findOrganizationByName('Acme [p-1]')
      .catch((e: unknown) => e);
    await requestArrived;
    vi.advanceTimersByTime(9_999);
    vi.advanceTimersByTime(1);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/timed out after 10 s/);
    expect((error as Error).message).not.toContain(PAT);
  });

  // X-C06, R-20: the sign-in check reads a network or deadline error as "ZITADEL unreachable" and lets the sign-in
  // through, so a refusal whose headers arrived must stay a refusal when its body breaks off.
  it('keeps the status of a refusal whose body breaks off', async () => {
    reply = (res) => {
      res.writeHead(403, { 'content-type': 'application/json', 'content-length': '1000' });
      res.write('{"code":"permission');
      setTimeout(() => res.socket?.destroy(), 10);
    };
    const error = await client()
      .getSessionFactors('s-1')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZitadelHttpError);
    expect(error).toMatchObject({ status: 403 });
  });

  it('keeps the status of a refusal whose body never finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started!: () => void;
    const bodyStarted = new Promise<void>((resolve) => (started = resolve));
    reply = (res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.write('{"code":"permission', () => started());
    };

    const outcome = client()
      .getSessionFactors('s-1')
      .catch((e: unknown) => e);
    await bodyStarted;
    // Real I/O turns (setImmediate is not faked) so the client reads the 403 headers before the deadline fires.
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(10_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(ZitadelHttpError);
    expect(error).toMatchObject({ status: 403 });
  });
});
