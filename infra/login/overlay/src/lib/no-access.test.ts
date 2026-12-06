import { describe, expect, it } from 'vitest';
import { noAccessReason, noAccessUrl } from './no-access';

describe('no-access reason and page URL', () => {
  it('tells an organization refusal from a role refusal and builds the page URL', () => {
    expect(
      noAccessReason({
        code: 7,
        message: '[permission_denied] Errors.User.ProjectRequired (OIDC-foSyH49RvL)',
      }),
    ).toBe('organization');
    expect(
      noAccessReason({
        code: 7,
        message: '[permission_denied] Errors.User.GrantRequired (OIDC-foSyH49RvL)',
      }),
    ).toBe('role');
    // a translated message does not name the key
    expect(
      noAccessReason({
        code: 7,
        message: '[permission_denied] User has no grant (OIDC-foSyH49RvL)',
      }),
    ).toBe('role');
    expect(noAccessReason('[permission_denied] User has no grant (OIDC-foSyH49RvL)')).toBe('role');
    expect(noAccessReason(null)).toBe('role');

    expect(noAccessUrl('oidc_1')).toBe('/no-access?requestId=oidc_1');
    expect(noAccessUrl('oidc_1', 'organization')).toBe(
      '/no-access?requestId=oidc_1&reason=organization',
    );
  });
});
