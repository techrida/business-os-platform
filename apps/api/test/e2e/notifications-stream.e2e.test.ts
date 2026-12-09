// The live badge stream end to end (X-C17): the real AppModule on a real port, real Postgres. A pg_notify on the badge
// channel stands in for a committed bell change (badge-stream.integration.test.ts proves notifyUser sends it).
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let world: ApprovalsWorld;
/** Its own tenant and staff org: `users.zitadel_user_id` is unique, so the approvals world's ids are taken. */
let isolated: Awaited<ReturnType<typeof createIsolatedStaffOrg>>;
let base: string;
let filesRoot: string;

beforeAll(async () => {
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-files-'));
  isolated = await createIsolatedStaffOrg(e2e);
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-stream');
  Object.assign(process.env, {
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-stream-docs-link-secret-0123456789abcdef',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
    PORTAL_PUBLIC_URL: 'http://portal.e2e.test',
  });
  t = await startApp();
  // fetch reads the stream as a browser would, so the API needs a real port (as bff-contract.e2e.test.ts).
  await t.app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
});

afterAll(async () => {
  await t?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await t.token(isolated.staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

/** An open stream; `until` resolves true once the text so far contains `needle`, false after `ms`. */
async function openStream(key: PersonaKey) {
  const abort = new AbortController();
  const res = await fetch(`${base}/v1/notifications/stream`, {
    headers: { authorization: await auth(key), accept: 'text/event-stream' },
    signal: abort.signal,
  });
  if (res.body === null) throw new Error('the stream has no body');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  let pending: Promise<ReadableStreamReadResult<string>> | null = null;

  async function until(needle: string, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (!text.includes(needle)) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      pending ??= reader.read();
      const result = await Promise.race([
        pending,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), left)),
      ]);
      if (result === null) return false;
      pending = null;
      if (result.done) return text.includes(needle);
      text += result.value;
    }
    return true;
  }

  return {
    res,
    until,
    /** Forgets what was read so far, so the next `until` sees only new events. */
    reset: () => {
      text = '';
    },
    close: () => abort.abort(),
  };
}

const announce = (userId: string) =>
  world.pool.query('select pg_notify($1, $2)', ['bos_badge', `${isolated.tenantId}:${userId}`]);

describe('GET /v1/notifications/stream', () => {
  it('streams counts to its own user within 2 s and pings on open', async () => {
    const stream = await openStream('sales');
    try {
      expect(stream.res.status).toBe(200);
      expect(stream.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
      expect(await stream.until('event: ping', 2_000)).toBe(true);
      // The listener calls every stream once when it connects; let that settle before the real event.
      await stream.until('event: counts', 1_000);
      stream.reset();

      await announce(world.personas.sales.userId);
      expect(await stream.until('event: counts', 2_000)).toBe(true);
    } finally {
      stream.close();
    }
  });

  it("does not send another user's change, and refuses without a token", async () => {
    const stream = await openStream('sales');
    try {
      expect(await stream.until('event: ping', 2_000)).toBe(true);
      await stream.until('event: counts', 1_000);
      stream.reset();

      await announce(world.personas.founder.userId);
      expect(await stream.until('event: counts', 1_000)).toBe(false);
    } finally {
      stream.close();
    }

    const anonymous = await fetch(`${base}/v1/notifications/stream`, {
      headers: { accept: 'text/event-stream' },
    });
    expect(anonymous.status).toBe(401);
  });
});
