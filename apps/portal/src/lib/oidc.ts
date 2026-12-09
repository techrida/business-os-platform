import 'server-only';

import { createOidcClient } from '@bos/bff-core';

import { ApiError, checkSignIn } from './api';
import { portalCookieName } from './cookie-name';
import { getEnv } from './env';
import { getRedis } from './session';

/**
 * OIDC sign-in for the portal BFF. The client lives in @bos/bff-core (shared with the workspace); this file
 * passes the portal's cookie names, env and logout target (no dev account switch), and keeps the names every
 * importer uses.
 */
const client = createOidcClient({
  app: 'portal',
  cookieName: portalCookieName,
  env: () => getEnv(),
  redis: () => getRedis(),
  postLogoutRedirectUri: () => getEnv().PORTAL_PUBLIC_URL.replace(/\/+$/, '') + '/',
  devAccountSwitch: () => false,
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
