import 'server-only';

// Server-only calls to the Settings > Alerts routes. Same rules as api-admin.ts: the user's session goes with every
// call and every answer is parsed with Zod, so a drifting API shape fails here (502) instead of rendering garbage.
import {
  type AlertSettingsDto,
  AlertSettingsDtoSchema,
  type AlertTestResultDto,
  AlertTestResultDtoSchema,
  type UpdateAlertSettingsBody,
} from '@bos/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

async function call<S extends z.ZodType>(
  session: Session,
  method: 'GET' | 'PUT' | 'POST',
  path: string,
  schema: S,
  body?: unknown,
): Promise<z.infer<S>> {
  const res = await apiFetch(
    session,
    path,
    body === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  );
  const text = await res.text();
  let answer: unknown;
  try {
    answer = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    answer = text;
  }
  if (!res.ok)
    throw new ApiError(res.status, `${method} ${path} failed with ${res.status}`, answer);
  const parsed = schema.safeParse(answer);
  if (!parsed.success) {
    throw new ApiError(502, `${method} ${path} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

export function getAlertSettings(session: Session): Promise<AlertSettingsDto> {
  return call(session, 'GET', '/v1/admin/alerts', AlertSettingsDtoSchema);
}

export function updateAlertSettings(
  session: Session,
  body: UpdateAlertSettingsBody,
): Promise<AlertSettingsDto> {
  return call(session, 'PUT', '/v1/admin/alerts', AlertSettingsDtoSchema, body);
}

export function sendTestAlert(session: Session): Promise<AlertTestResultDto> {
  return call(session, 'POST', '/v1/admin/alerts/test', AlertTestResultDtoSchema);
}
