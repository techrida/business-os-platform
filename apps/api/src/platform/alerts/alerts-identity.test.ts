// The picture Discord shows for operator alerts (R-65): the saved address, else the organisation logo, else none.
import { describe, expect, it } from 'vitest';

import { alertsAvatarUrl } from './alerts-identity';

const T = '0B8F5D2E-1C2A-4E3B-9F00-1234567890AB';

describe('alertsAvatarUrl', () => {
  it.each([
    [' https://cdn.example/a.png ', T, 'https://app.example/', 'https://cdn.example/a.png'],
    ['', T, 'https://app.example/', `https://app.example/brand/logo/${T.toLowerCase()}`],
    ['', null, 'https://app.example', null],
    ['', T, undefined, null],
  ] as const)(
    'the picture is the saved address, else the logo, else none: (%j, %s, %s)',
    (stored, logoTenantId, workspaceUrl, expected) => {
      expect(alertsAvatarUrl(stored, logoTenantId, workspaceUrl)).toBe(expected);
    },
  );
});
