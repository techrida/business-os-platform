import 'server-only';

import { createSessionRouteHandlers, createSessionsClient } from '@bos/bff-core';

import { ApiError, apiFetch } from './api';
import { meFailure, meSession, noContent, readIdToken } from './api-me';
import { jsonResponse } from './bff';
import { sessionRef, sessionTimes, type Session } from './session';

const sessions = createSessionsClient<Session>({
  apiFetch: (session, path, init) => apiFetch(session, path, init),
  createError: (status, message, body) => new ApiError(status, message, body),
  errorStatus: (err) => (err instanceof ApiError ? err.status : undefined),
  sessionRef: (id) => sessionRef(id),
  sessionTimes: (refs) => sessionTimes(refs),
});

export const {
  listMySessions,
  revokeMySession,
  revokeMyOtherSessions,
  listMySignIns,
  recordSignIn,
  sessionsWithTimes,
  logSignIn,
} = sessions;

export const sessionRouteHandlers = createSessionRouteHandlers<Session>({
  app: 'portal',
  sessions,
  meSession,
  readIdToken,
  meFailure,
  jsonResponse,
  noContent,
});
