// The internal route sends the provisioner PAT in plain http, so the name in ZITADEL_API_URL must resolve to a
// private or loopback address only. A single-label name such as `zitadel-api` passes config validation, but a DNS
// search suffix could still turn it into a public address. These tests answer the client's name lookups through a
// mocked node:dns and check that a public answer is refused before any byte reaches the network.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../config/config';
import { ZITADEL_ENDPOINTS, ZitadelAdminClient } from './zitadel-admin.client';

/** What the mocked resolver answers for every name, in dns.lookup's `all: true` shape. */
const dnsAnswer = vi.hoisted(() => ({
  addresses: [] as Array<{ address: string; family: number }>,
  asked: [] as string[],
}));

vi.mock('node:dns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns')>();
  const lookup = (hostname: string, options: unknown, callback: unknown): void => {
    const cb = (typeof options === 'function' ? options : callback) as (
      err: Error | null,
      address: unknown,
      family?: number,
    ) => void;
    const all = typeof options === 'object' && options !== null && 'all' in options && options.all;
    dnsAnswer.asked.push(hostname);
    const [first] = dnsAnswer.addresses;
    process.nextTick(() =>
      all ? cb(null, dnsAnswer.addresses) : cb(null, first?.address, first?.family),
    );
  };
  return { ...actual, lookup, default: { ...actual, lookup } };
});

const PAT = 'lookup-guard-pat-value';

let server: Server;
let port: number;
let seen: IncomingHttpHeaders[];

beforeEach(async () => {
  seen = [];
  dnsAnswer.addresses = [];
  dnsAnswer.asked = [];
  server = createServer((req, res) => {
    seen.push(req.headers);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: [{ id: 'o-1', name: 'Acme [p-1]' }] }));
    });
  });
  server.on('connection', () => seen.push({ connection: 'opened' }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function client(): ZitadelAdminClient {
  return new ZitadelAdminClient({
    ZITADEL_API_URL: `http://zitadel-api:${port}`,
    ZITADEL_HOST_HEADER: 'auth.example.com',
    ZITADEL_PROVISIONER_TOKEN: PAT,
  } as CoreConfig);
}

describe('the internal route refuses a service name that resolves to a public address', () => {
  it('refuses before connecting when the name resolves to a public address, naming the host and never the token', async () => {
    dnsAnswer.addresses = [{ address: '93.184.216.34', family: 4 }];
    const error = await client()
      .findOrganizationByName('Acme [p-1]')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(dnsAnswer.asked).toEqual(['zitadel-api']);
    expect((error as Error).message).toMatch(/zitadel-api resolved to a public address/);
    expect((error as Error).message).toContain(ZITADEL_ENDPOINTS.listOrganizations);
    expect((error as Error).message).not.toContain(PAT);
    expect(seen).toEqual([]);
  });

  it('refuses the security calls the same way, before a password leaves the process (PROD-U34)', async () => {
    dnsAnswer.addresses = [{ address: '93.184.216.34', family: 4 }];
    await expect(client().changePassword('u-1', 'old', 'new')).rejects.toThrow(
      /zitadel-api resolved to a public address/,
    );
    await expect(client().signInPolicy('o-1')).rejects.toThrow(
      /zitadel-api resolved to a public address/,
    );
    expect(seen).toEqual([]);
  });

  it('refuses when any one of the answers is public', async () => {
    dnsAnswer.addresses = [
      { address: '127.0.0.1', family: 4 },
      { address: '2001:db8::1', family: 6 },
    ];
    await expect(client().findOrganizationByName('Acme [p-1]')).rejects.toThrow(
      /zitadel-api resolved to a public address/,
    );
    expect(seen).toEqual([]);
  });

  it('connects to the checked address when every answer is private or loopback', async () => {
    dnsAnswer.addresses = [{ address: '127.0.0.1', family: 4 }];
    await expect(client().findOrganizationByName('Acme [p-1]')).resolves.toBe('o-1');
    expect(dnsAnswer.asked).toContain('zitadel-api');
    expect(seen.find((h) => h.host !== undefined)?.host).toBe('auth.example.com');
  });
});
