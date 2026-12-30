import 'server-only';

import {
  ClientCatalogResponseSchema,
  type ClientCatalogResponse,
  type UpdateClientCatalogBody,
} from '@bos/contracts';

import { call, jsonInit, queryPath } from './api-call';
import type { Session } from './session';

/** `GET /v1/settings/client-catalog`: every active sellable item, split for the chosen scope. */
export function getClientCatalog(
  session: Session,
  customerId?: string,
): Promise<ClientCatalogResponse> {
  return call(
    session,
    queryPath('/v1/settings/client-catalog', { customerId }),
    ClientCatalogResponseSchema,
  );
}

/** `PUT /v1/settings/client-catalog`: replaces the organisation default or one client's list. */
export function updateClientCatalog(
  session: Session,
  body: UpdateClientCatalogBody,
): Promise<ClientCatalogResponse> {
  return call(
    session,
    '/v1/settings/client-catalog',
    ClientCatalogResponseSchema,
    jsonInit('PUT', body),
  );
}
