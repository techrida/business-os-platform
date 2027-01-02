import 'server-only';

import { createSessionStore, limitsFor, type Session } from '@bos/bff-core';
import { cookies } from 'next/headers';
import { cache } from 'react';

import { cookieName } from './cookie-name';
import { getEnv } from './env';
import { refreshTokens } from './oidc';
import { SessionUnavailableError } from './session-unavailable';

/**
 * Server-side sessions for the workspace BFF. The store lives in @bos/bff-core (shared with the portal);
 * this file passes the workspace's cookie name, env, limits and Next's request APIs, and keeps the
 * names every importer uses.
 */
const store = createSessionStore<Session>({
  cookies,
  cache,
  app: 'workspace',
  sessionCookie: cookieName('session'),
  orgKinds: ['staff', 'customer', 'vendor'],
  partyRequired: false,
  limits: limitsFor,
  env: () => getEnv(),
  refreshTokens: (token) => refreshTokens(token),
  unavailableError: SessionUnavailableError,
});

export type { DiagnosticsBinding, GetSessionOptions, Session } from '@bos/bff-core';
export type { SessionTimes } from '@bos/bff-core';
export {
  ABSOLUTE_SECONDS,
  everyReachableForm,
  IDLE_SECONDS,
  limitsFor,
  onClientError,
  PRIVILEGED_ABSOLUTE_SECONDS,
  PRIVILEGED_IDLE_SECONDS,
  PRIVILEGED_ROLES,
  safeReturnTo,
  sessionRef,
  signInPath,
  VALKEY_CLIENT_OPTIONS,
  whenReady,
} from '@bos/bff-core';

export const SESSION_COOKIE = store.SESSION_COOKIE;
export const {
  getRedis,
  __setRedisForTests,
  createSession,
  setSessionCookie,
  clearSessionCookie,
  destroySession,
  peekSession,
  sessionTimes,
  getSession,
  readForDiagnostics,
  setDiagBinding,
} = store;
