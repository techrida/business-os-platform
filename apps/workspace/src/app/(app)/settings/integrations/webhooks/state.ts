import type { ActionState } from '../../action-state';

/** The Add dialog's state. `secret` is set only on success and is shown once by TokenOnce. */
export interface AddWebhookState extends ActionState {
  secret?: string;
  webhookName?: string;
}

export const ADD_WEBHOOK_IDLE: AddWebhookState = { status: 'idle', message: '' };
