import type { ActionState } from '../../action-state';

/** The create dialog's state. `token` is set only on success and is shown once by TokenOnce. */
export interface CreateApiClientState extends ActionState {
  token?: string;
  clientName?: string;
  /** Not secret; shown beside the token so the other system can ask ZITADEL for access tokens (R-29). */
  clientId?: string;
  tokenUrl?: string;
  scope?: string;
}

export const CREATE_API_CLIENT_IDLE: CreateApiClientState = { status: 'idle', message: '' };
