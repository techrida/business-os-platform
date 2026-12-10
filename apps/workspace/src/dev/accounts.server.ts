import 'server-only';
import {
  authorizeDevelopmentAccount,
  developmentAccounts,
  devToolsEnabled,
  trustedDevelopmentOrigin,
} from '@bos/dev-accounts';
import { beginLogin } from '@/lib/oidc';
import { everyReachableForm, safeReturnTo } from '@/lib/session';

export async function pickerAccounts() {
  return (await developmentAccounts()).map((account) => ({
    ...account,
    action: account.portalKind
      ? new URL('/dev/api/accounts', trustedDevelopmentOrigin(process.env.PORTAL_PUBLIC_URL ?? ''))
          .href
      : '/dev/api/accounts',
  }));
}

export { developmentAccounts };

export function localDevelopmentRequest(
  req: Request,
  mutation = false,
  allowPortal = false,
): boolean {
  if (!devToolsEnabled()) return false;
  try {
    const configured = trustedDevelopmentOrigin(process.env.WORKSPACE_PUBLIC_URL ?? '');
    trustedDevelopmentOrigin(process.env.OIDC_ISSUER ?? '');
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    if (host !== configured.host) return false;
    const origin = req.headers.get('origin');
    if (mutation && origin !== configured.origin) {
      // Only the account switch POST accepts a cross-origin form from the exact configured portal.
      return (
        allowPortal &&
        origin === trustedDevelopmentOrigin(process.env.PORTAL_PUBLIC_URL ?? '').origin
      );
    }
    const site = req.headers.get('sec-fetch-site');
    return !site || site === 'same-origin' || site === 'none';
  } catch {
    return false;
  }
}

// Sign-in plumbing, the dev pages and the no-access screens: a switch made there goes to Overview.
const NO_RETURN = ['/auth', '/dev', '/no-access', '/staff-only'];

/** The page to open after a switch: a same-origin path and query (safeReturnTo), else Overview. */
export function devSwitchReturnTo(raw: FormDataEntryValue | null): string {
  const path = safeReturnTo(typeof raw === 'string' ? raw : null);
  // Compared at every decoded and normalised form, in any order, as a router may match it: `/%61uth/login` is
  // `/auth/login`, and so is `/x%252fy/%252e%252e/%2561uth/login` once decoded, normalised and decoded again.
  // safeReturnTo has already refused anything whose forms do not settle within its limit.
  const returnsThere = (form: string) => {
    const { pathname } = new URL(form, 'https://return.invalid');
    return NO_RETURN.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  };
  return everyReachableForm(path, (form) => !returnsThere(form)) ? path : '/';
}

export async function switchDevelopmentAccount(
  id: string,
  returnTo = '/',
): Promise<{ callback: URL; binding: string }> {
  if (!(await developmentAccounts()).some((account) => account.id === id && !account.portalKind))
    throw new Error('Unavailable account');
  const { url, binding } = await beginLogin({ prompt: 'login', returnTo, devAccountSwitch: true });
  return { callback: await authorizeDevelopmentAccount(id, url), binding };
}
