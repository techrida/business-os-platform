import { ApiError } from '@/lib/api-error';
import type { Session } from '@/lib/session';

export const TEST_ID = '11111111-1111-4111-8111-111111111111';
export const TEST_DOCUMENT_ID = '22222222-2222-4222-8222-222222222222';
export const TEST_VERSION_ID = '33333333-3333-4333-8333-333333333333';

function isEntries(
  input: Record<string, string> | readonly (readonly [string, string])[],
): input is readonly (readonly [string, string])[] {
  return Array.isArray(input);
}

export function form(
  input: Record<string, string> | readonly (readonly [string, string])[],
  repeated: Record<string, readonly string[]> = {},
): FormData {
  const data = new FormData();
  if (isEntries(input)) {
    for (const [name, value] of input) data.append(name, value);
    return data;
  }
  for (const [name, value] of Object.entries(input)) data.set(name, value);
  for (const [name, values] of Object.entries(repeated)) {
    for (const value of values) data.append(name, value);
  }
  return data;
}

export function apiError(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): ApiError {
  return new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678', ...extra },
  });
}

export function staffSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    sub: 'inventory-test-user',
    orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    orgKind: 'staff',
    roles: [],
    accessToken: 'session-token',
    accessExp: 0,
    createdAt: 0,
    lastSeenAt: 0,
    ...overrides,
  };
}
