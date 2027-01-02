import 'server-only';

import { createSessionStore, type Session as BffSession, standardLimits } from '@bos/bff-core';
import { cookies } from 'next/headers';
import { cache } from 'react';

import { portalCookieName } from './cookie-name';
import { getEnv } from './env';
import { refreshTokens } from './oidc';
import { SessionUnavailableError } from './session-unavailable';

/**
 * Server-side sessions for the portal BFF. The store lives in @bos/bff-core (shared with the workspace);
 * this file passes the portal's cookie name, env and Next's request APIs, and keeps the names every
 * importer uses. A session exists only for a customer or vendor user whose IdP org maps to a party
 * (ADR 0027), so `orgKind` is `customer` or `vendor` and `partyId` is always set.
 */
export type Session = BffSession & { orgKind: 'customer' | 'vendor'; partyId: string };

const store = createSessionStore<Session>({
  cookies,
  cache,
  app: 'portal',
  sessionCookie: portalCookieName('session'),
  orgKinds: ['customer', 'vendor'],
  partyRequired: true,
  limits: standardLimits,
  env: () => getEnv(),
  refreshTokens: (token) => refreshTokens(token),
  unavailableError: SessionUnavailableError,
});

export type { DiagnosticsBinding, GetSessionOptions } from '@bos/bff-core';
export type { SessionTimes } from '@bos/bff-core';
export {
  ABSOLUTE_SECONDS,
  IDLE_SECONDS,
  onClientError,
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
  sessionStatus,
  getSession,
  sessionTimes,
  readForDiagnostics,
  setDiagBinding,
} = store;
