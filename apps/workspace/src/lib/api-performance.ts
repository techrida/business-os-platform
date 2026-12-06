import 'server-only';

import {
  PerformanceCycleDetailDtoSchema,
  PerformanceCycleDtoSchema,
  PerformanceTemplateDtoSchema,
  type CreatePerformanceCycleBody,
  type CreatePerformanceTemplateBody,
  type PerformanceCycleDetailDto,
  type PerformanceCycleDto,
  type PerformanceTemplateDto,
  type PutCycleParticipantsBody,
  type SavePerformanceTemplateVersionBody,
  type UpdatePerformanceCycleBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `/v1/performance/templates` and `/v1/performance/cycles` (P7 unit H24). H25 and H26 add
// their review routes to this file and reuse its private helpers.

async function send(
  session: Session,
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; body: unknown }> {
  const res = await apiFetch(session, path, init);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep a non-JSON error body as text. */
  }
  if (!res.ok) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  }
  return { res, body };
}

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const { body } = await send(session, path, init);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

const seg = encodeURIComponent;

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

const TEMPLATES = '/v1/performance/templates';
const CYCLES = '/v1/performance/cycles';

export function listPerformanceTemplates(session: Session): Promise<PerformanceTemplateDto[]> {
  return call(session, TEMPLATES, z.array(PerformanceTemplateDtoSchema));
}

/** The API has no single-template route: the list, then the one with this id. */
export async function getPerformanceTemplate(
  session: Session,
  id: string,
): Promise<PerformanceTemplateDto | null> {
  const templates = await listPerformanceTemplates(session);
  return templates.find((t) => t.id === id) ?? null;
}

export function createPerformanceTemplate(
  session: Session,
  body: CreatePerformanceTemplateBody,
): Promise<PerformanceTemplateDto> {
  return call(session, TEMPLATES, PerformanceTemplateDtoSchema, json('POST', body));
}

export function savePerformanceTemplateVersion(
  session: Session,
  id: string,
  body: SavePerformanceTemplateVersionBody,
): Promise<PerformanceTemplateDto> {
  return call(
    session,
    `${TEMPLATES}/${seg(id)}/versions`,
    PerformanceTemplateDtoSchema,
    json('POST', body),
  );
}

export function publishPerformanceTemplateVersion(
  session: Session,
  id: string,
  versionId: string,
  expectedVersion: number,
): Promise<PerformanceTemplateDto> {
  return call(
    session,
    `${TEMPLATES}/${seg(id)}/versions/${seg(versionId)}/publish`,
    PerformanceTemplateDtoSchema,
    json('POST', { expectedVersion }),
  );
}

export function listPerformanceCycles(session: Session): Promise<PerformanceCycleDto[]> {
  return call(session, CYCLES, z.array(PerformanceCycleDtoSchema));
}

export function getPerformanceCycle(
  session: Session,
  id: string,
): Promise<PerformanceCycleDetailDto> {
  return call(session, `${CYCLES}/${seg(id)}`, PerformanceCycleDetailDtoSchema);
}

export function createPerformanceCycle(
  session: Session,
  body: CreatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  return call(session, CYCLES, PerformanceCycleDtoSchema, json('POST', body));
}

export function updatePerformanceCycle(
  session: Session,
  id: string,
  body: UpdatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  return call(session, `${CYCLES}/${seg(id)}`, PerformanceCycleDtoSchema, json('PATCH', body));
}

export function putCycleParticipants(
  session: Session,
  id: string,
  body: PutCycleParticipantsBody,
): Promise<PerformanceCycleDetailDto> {
  return call(
    session,
    `${CYCLES}/${seg(id)}/participants`,
    PerformanceCycleDetailDtoSchema,
    json('PUT', body),
  );
}

export function movePerformanceCycle(
  session: Session,
  id: string,
  move: 'open' | 'advance' | 'close' | 'discard',
  expectedVersion: number,
): Promise<PerformanceCycleDto> {
  return call(
    session,
    `${CYCLES}/${seg(id)}/${move}`,
    PerformanceCycleDtoSchema,
    json('POST', { expectedVersion }),
  );
}
