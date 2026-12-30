import 'server-only';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export function devToolsEnabled(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.BOS_DEV_TOOLS === '1';
}

// BOS_DEV_ACCOUNT_SERVICE: privileged local test entry, never imported by production routes.
// Only operator-configured exact HTTPS origins extend the local development boundary.
// This is not a wildcard trust of a private network or of every host under a shared domain.
export function trustedDevelopmentOrigin(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid development origin');
  const local =
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname.endsWith('.bos.test');
  const configured = (process.env.BOS_DEV_TRUSTED_ORIGINS ?? '').split(',').map((v) => v.trim());
  if (!local && !configured.includes(url.origin)) throw new Error('Untrusted development origin');
  return url;
}

async function api(path: string, body?: unknown): Promise<unknown> {
  if (!devToolsEnabled()) throw new Error('Development only');
  // Privileged login-client calls stay on the private identity API even when browser OIDC
  // is exposed through a restricted HTTPS bridge. No credentials go to the public bridge.
  const base = trustedDevelopmentOrigin(
    process.env.BOS_DEV_IDENTITY_API_URL ?? process.env.OIDC_ISSUER ?? '',
  );
  const token = (
    await readFile(
      /* turbopackIgnore: true */ process.env.BOS_DEV_LOGIN_CLIENT_TOKEN_FILE ?? '',
      'utf8',
    )
  ).trim();
  const response = await fetch(new URL(path, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'Connect-Protocol-Version': '1',
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Development identity request failed');
  return response.json();
}

type PortalKind = 'customer' | 'vendor';
export interface DevelopmentAccount {
  id: string;
  label: string;
  login: string;
  role?: string;
  portalKind?: PortalKind;
}

interface SeedAccountMeta {
  portalKind?: PortalKind;
  role?: string;
}

async function seededAccountMeta(): Promise<Map<string, SeedAccountMeta>> {
  const path = process.env.BOS_DEV_PERSONAS_FILE;
  if (!path) return new Map();
  let contents: string;
  try {
    contents = await readFile(/* turbopackIgnore: true */ path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw err;
  }
  const seeds = z
    .array(z.object({ username: z.string(), orgKind: z.string(), role: z.string().optional() }))
    .parse(JSON.parse(contents));
  const result = new Map<string, SeedAccountMeta>();
  for (const seed of seeds) {
    const portalKind =
      seed.orgKind === 'customer' || seed.orgKind === 'vendor' ? seed.orgKind : undefined;
    result.set(seed.username, {
      ...(portalKind ? { portalKind } : {}),
      ...(seed.role ? { role: seed.role } : {}),
    });
  }
  return result;
}

export async function developmentAccounts(): Promise<DevelopmentAccount[]> {
  if (!devToolsEnabled()) throw new Error('Development only');
  const seeds = await seededAccountMeta();
  const accounts: DevelopmentAccount[] = [];
  for (let offset = 0; ; offset += 100) {
    const result = z
      .object({
        result: z
          .array(
            z.object({
              userId: z.string(),
              state: z.string(),
              username: z.string(),
              details: z.object({ resourceOwner: z.string() }).optional(),
              preferredLoginName: z.string(),
              human: z
                .object({ profile: z.object({ displayName: z.string().optional() }).optional() })
                .optional(),
            }),
          )
          .default([]),
      })
      .parse(
        await api('/zitadel.user.v2.UserService/ListUsers', {
          query: { offset: String(offset), limit: 100 },
        }),
      );
    const users = result.result ?? [];
    for (const user of users) {
      if (user.human && user.state === 'USER_STATE_ACTIVE') {
        const owner = user.details?.resourceOwner;
        const meta = seeds.get(user.username);
        const portalKind =
          owner && owner === process.env.ZITADEL_CUSTOMER_ORG_ID
            ? 'customer'
            : owner && owner === process.env.ZITADEL_VENDOR_ORG_ID
              ? 'vendor'
              : meta?.portalKind;
        accounts.push({
          id: user.userId,
          label: user.human.profile?.displayName || user.username,
          login: user.preferredLoginName,
          ...(meta?.role ? { role: meta.role } : {}),
          ...(portalKind ? { portalKind } : {}),
        });
      }
    }
    if (users.length < 100) break;
    if (offset >= 10000) throw new Error('Development account limit exceeded');
  }
  return accounts;
}

// Finish only an authorization transaction started by the calling app's OIDC client.
export async function authorizeDevelopmentAccount(id: string, url: URL): Promise<URL> {
  const issuer = trustedDevelopmentOrigin(process.env.OIDC_ISSUER ?? '');
  let target = url;
  let requestId: string | null = null;
  for (let hop = 0; hop < 6; hop++) {
    if (target.origin !== issuer.origin) throw new Error('Unexpected login origin');
    requestId = target.searchParams.get('authRequest') ?? target.searchParams.get('authRequestID');
    if (requestId) break;
    const response = await fetch(target, {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const location = response.headers.get('location');
    if (!location) throw new Error('Missing authorization redirect');
    target = new URL(location, target);
  }
  if (!requestId) throw new Error('Missing authorization request');
  // The dedicated local login client is the authentication authority for this test-only flow.
  // No password changes, MFA seeds, fabricated tokens, or project-role overrides.
  const session = z
    .object({ sessionId: z.string(), sessionToken: z.string() })
    .parse(await api('/v2/sessions', { checks: { user: { userId: id } }, lifetime: '600s' }));
  const result = z.object({ callbackUrl: z.string() }).parse(
    await api(`/v2/oidc/auth_requests/${encodeURIComponent(requestId)}`, {
      session: { sessionId: session.sessionId, sessionToken: session.sessionToken },
    }),
  );
  const callback = new URL(result.callbackUrl);
  const expected = new URL(process.env.OIDC_REDIRECT_URI!);
  if (
    callback.origin !== expected.origin ||
    callback.pathname !== expected.pathname ||
    callback.searchParams.has('error')
  )
    throw new Error('Authorization failed');
  return callback;
}
