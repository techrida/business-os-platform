import 'server-only';

import { createOidcClient } from '@bos/bff-core';

import { ApiError, checkSignIn } from './api';
import { portalCookieName } from './cookie-name';
import { getEnv } from './env';
import { getRedis } from './session';

/**
 * OIDC sign-in for the portal BFF. The client lives in @bos/bff-core (shared with the workspace); this file
 * passes the portal's cookie names, env, logout target and dev-tools check, and keeps the names every
 * importer uses.
 */
const client = createOidcClient({
  app: 'portal',
  cookieName: portalCookieName,
  env: () => getEnv(),
  redis: () => getRedis(),
  postLogoutRedirectUri: () => getEnv().PORTAL_PUBLIC_URL.replace(/\/+$/, '') + '/',
  // Next inlines this flag for both next dev and dev-profile builds; production builds get '0'.
  devAccountSwitch: () => process.env.BOS_DEV_TOOLS === '1',
  checkSignIn: (accessToken, idToken, notBefore) => checkSignIn(accessToken, idToken, notBefore),
  apiError: () => ApiError,
});

export {
  IdleSignInError,
  isMaxAge,
  LoginBindingError,
  LoginRetryLaterError,
  LoginStateExpiredError,
  MAX_LOGIN_MAX_AGE,
  OIDC_SCOPES,
  SignInRejectedError,
  StaleSignInError,
} from '@bos/bff-core';
export type { LoginOutcome, OidcTokens } from '@bos/bff-core';

export const {
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  SIGNED_OUT_COOKIE,
  SIGNED_OUT_COOKIE_MAX_AGE,
  SIGNED_IN_COOKIE,
  SIGNED_IN_COOKIE_MAX_AGE,
  getOidcConfig,
  __resetOidcForTests,
  beginLogin,
  completeLogin,
  foreignIssuer,
  settleLogin,
  awaitLoginOutcome,
  refreshTokens,
  endSessionUrl,
  idleSignInLocation,
} = client;
