export const WEBHOOK_NAME_MAX = 120;
export const WEBHOOK_URL_MAX = 2000;
export const WEBHOOK_EVENTS_MAX = 50;
export const SECRET_NOTICE = 'This signing secret is shown once. Copy it now.';
export const RESUME_EXPLAINED =
  'Business OS sends a test delivery first. Only when it is answered is the webhook turned on again. Matching events from the last seven days that have not yet been queued can then be sent.';
export const DELETE_EXPLAINED =
  'Business OS stops sending to this address. Deliveries still waiting are cancelled. This cannot be undone.';
export const RETRY_TIMING =
  'Newest first. A failed delivery is tried again after 1, 5, 10 and 20 minutes, then marked failed.';
export const NO_EVENT_TYPES = 'No event can be sent to a webhook yet.';
