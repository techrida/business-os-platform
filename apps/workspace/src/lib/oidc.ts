import 'server-only';

import { createOidcClient } from '@bos/bff-core';

import { devToolsEnabled } from '@/dev/enabled';

import { ApiError, checkSignIn } from './api';
import { cookieName } from './cookie-name';
import { getEnv } from './env';
import { getRedis } from './session';

/**
 * OIDC sign-in for the workspace BFF. The client lives in @bos/bff-core (shared with the portal); this file
 * passes the workspace's cookie names, env, logout target and dev-tools check, and keeps the names every
 * importer uses.
 */
const client = createOidcClient({
  app: 'workspace',
  cookieName,
  env: () => getEnv(),
  redis: () => getRedis(),
  postLogoutRedirectUri: () => getEnv().WORKSPACE_PUBLIC_URL.replace(/\/+$/, '') + '/',
  devAccountSwitch: devToolsEnabled,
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
