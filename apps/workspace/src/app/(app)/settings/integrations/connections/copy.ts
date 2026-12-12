export const CONNECTION_NAME_MAX = 120;
export const JSON_TEXT_MAX = 20_000;
export const DISABLE_EXPLAINED =
  'Business OS stops using this connection. Its call log is kept. To use the service again, add a new connection.';
export const RETRY_EXPLAINED =
  'The call is queued again with a fresh set of tries. The audit log records who retried it.';
export const CREDENTIALS_HINT = 'Stored encrypted. Never shown again, not even to you.';
export const SETTINGS_HINT =
  'As JSON, for example {"region": "np"}. Use {} when the service needs none.';
export const NO_ADAPTERS = 'No outside service can be connected yet.';
export const CALL_RETRY_TIMING =
  'Newest first. A call that fails is tried again until its limit, then marked failed.';
