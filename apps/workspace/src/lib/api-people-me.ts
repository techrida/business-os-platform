import 'server-only';

import { WorkSummaryDtoSchema, type WorkSummaryDto } from '@bos/contracts';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// The workspace's client of `GET /v1/me/work-summary` (P7, H10): the tiles of "My work" and the manager's team block.

const PATH = '/v1/me/work-summary';

export async function getWorkSummary(session: Session): Promise<WorkSummaryDto> {
  const res = await apiFetch(session, PATH, undefined);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep a non-JSON error body as text. */
  }
  if (!res.ok) throw new ApiError(res.status, `GET ${PATH} failed with ${res.status}`, body);
  const parsed = WorkSummaryDtoSchema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `GET ${PATH} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}
