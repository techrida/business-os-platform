import 'server-only';

import { CostCenterSchema, type CostCenter } from '@bos/contracts';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

/**
 * Typed writes from the workspace BFF to the acting entity's cost centres (`/v1/cost-centers`). Server-only:
 * every call carries the user's access token. Answers are parsed with the contract schema, so a drifted answer
 * fails here (502). Writes need `admin.settings.write` and an Idempotency-Key (the API answers 400 without
 * one). Cost centres are deactivated, never deleted. The list call lives in `api-procurement.ts`.
 */

export { listCostCenters } from './api-procurement';

const PATH = '/v1/cost-centers';

export interface CreateCostCentreBody {
  code: string;
  name: string;
}
export type UpdateCostCentreBody = { name: string } | { active: boolean };

/** `POST /v1/cost-centers`: the new active row. The code is unique per entity (409). */
export function createCostCentre(
  session: Session,
  body: CreateCostCentreBody,
  idempotencyKey: string,
): Promise<CostCenter> {
  return call(session, PATH, CostCenterSchema, jsonInit('POST', body, idempotencyKey));
}

/** `PATCH /v1/cost-centers/:id`: a new name, or the active flag. The code is fixed. */
export function updateCostCentre(
  session: Session,
  id: string,
  body: UpdateCostCentreBody,
  idempotencyKey: string,
): Promise<CostCenter> {
  return call(
    session,
    `${PATH}/${seg(id)}`,
    CostCenterSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}
