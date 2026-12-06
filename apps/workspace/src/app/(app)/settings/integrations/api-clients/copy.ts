export const API_CLIENT_NAME_MAX = 120;
export const EXPIRY_CHOICES = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'No expiry' },
] as const;
export const DEFAULT_EXPIRY = '90';
export const TOKEN_NOTICE = 'This token is shown once. Copy it now.';
export const REVOKE_EXPLAINED =
  'Systems that use this token are refused from now on. This cannot be undone; create a new client if you need access again.';
export const NO_PERMISSIONS_YET = 'Nothing can be given to an API client yet.';
