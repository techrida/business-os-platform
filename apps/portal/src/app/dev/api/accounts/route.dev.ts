import {
  authorizeDevelopmentAccount,
  developmentAccounts,
  devToolsEnabled,
  trustedDevelopmentOrigin,
} from '@bos/dev-accounts';
import { cookies } from 'next/headers';

import { beginLogin, LOGIN_COOKIE, LOGIN_COOKIE_MAX_AGE } from '@/lib/oidc';
import { checkLoginRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'cache-control': 'no-store' };

export async function POST(req: Request): Promise<Response> {
  if (!devToolsEnabled()) return new Response(null, { status: 404 });
  try {
    const portal = trustedDevelopmentOrigin(process.env.PORTAL_PUBLIC_URL ?? '');
    const workspace = trustedDevelopmentOrigin(process.env.WORKSPACE_PUBLIC_URL ?? '');
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    if (host !== portal.host || req.headers.get('origin') !== workspace.origin)
      return new Response(null, { status: 403, headers });
    if (!(await checkLoginRateLimit(req)).allowed)
      return new Response(null, { status: 429, headers });
    const id = (await req.formData()).get('account');
    if (typeof id !== 'string' || !/^\d{1,30}$/.test(id))
      return new Response(null, { status: 400, headers });
    const account = (await developmentAccounts()).find((user) => user.id === id);
    if (!account?.portalKind) return new Response(null, { status: 403, headers });

    const { url, binding } = await beginLogin({
      prompt: 'login',
      returnTo: account.portalKind === 'vendor' ? '/vendor' : '/',
      devAccountSwitch: true,
    });
    const callback = await authorizeDevelopmentAccount(id, url);
    (await cookies()).set(LOGIN_COOKIE, binding, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: LOGIN_COOKIE_MAX_AGE,
    });
    return new Response(null, { status: 303, headers: { ...headers, location: callback.href } });
  } catch {
    return new Response('Development sign-in failed. Reload and try again.', {
      status: 502,
      headers,
    });
  }
}
