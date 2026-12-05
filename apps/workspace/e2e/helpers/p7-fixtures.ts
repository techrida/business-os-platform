import { randomUUID } from 'node:crypto';

import type { APIRequestContext } from '@playwright/test';

import { persona } from './personas';

/**
 * Test data for P7 browser specs without clicking through screens: `p7Api` signs a seeded person in through the
 * dev account switch (no sign-in form, no one-time code) and then reads or posts JSON to Workspace Route
 * Handlers as that person. It works only against the dev-tools build of the Workspace (BOS_E2E_NEXT_DEV=1).
 *
 * One request context holds one signed-in person: a spec that needs two people passes two contexts.
 * It calls Workspace routes, not the API host, because the browser side never holds an API token (see ./api.ts).
 */

export interface P7Api {
  /** GET a Workspace path (for example `/api/projects`) as the signed-in person; the parsed JSON answer. */
  get<T>(path: string): Promise<T>;
  /** POST JSON to a Workspace Route Handler as the signed-in person; the parsed JSON answer. */
  post<T>(path: string, body: unknown): Promise<T>;
}

export async function p7Api(request: APIRequestContext, personaKey: string): Promise<P7Api> {
  const who = persona(personaKey);
  const origin = new URL(process.env.BASE_URL ?? 'https://app.localhost').origin;

  const list = await request.get(origin + '/dev/api/accounts');
  if (list.status() !== 200)
    throw new Error(
      `p7Api: GET /dev/api/accounts answered ${list.status()}. The Workspace must be the dev-tools build (BOS_E2E_NEXT_DEV=1).`,
    );
  const { accounts } = (await list.json()) as { accounts: { id: string; login: string }[] };
  const account = accounts.find((a) => a.login === who.preferredLoginName);
  if (!account) throw new Error(`p7Api: no dev account for persona "${personaKey}"`);

  const signIn = await request.post(origin + '/dev/api/accounts', {
    form: { account: account.id, returnTo: '/' },
    headers: { origin },
  });
  if (signIn.status() !== 200)
    throw new Error(`p7Api: sign-in as "${personaKey}" answered ${signIn.status()}`);

  const me = await request.get(origin + '/dev/api/whoami');
  if (me.status() !== 200 || !((await me.json()) as { roles: string[] }).roles.includes(who.role))
    throw new Error(`p7Api: signed in, but not as "${personaKey}"`);

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!path.startsWith('/') || path.startsWith('/v1/'))
      throw new Error(
        `p7Api calls Workspace routes only: "${path}" must start with "/" and must not start with "/v1/"`,
      );
    const response =
      method === 'GET'
        ? await request.get(origin + path, { headers: { accept: 'application/json' } })
        : await request.post(origin + path, {
            data: body,
            headers: { accept: 'application/json', origin, 'idempotency-key': randomUUID() },
          });
    if (!response.ok())
      throw new Error(
        `${method} ${path} answered ${response.status()}: ${(await response.text()).slice(0, 200)}`,
      );
    return (await response.json()) as T;
  }

  return {
    get: <T>(path: string) => call<T>('GET', path),
    post: <T>(path: string, body: unknown) => call<T>('POST', path, body),
  };
}
