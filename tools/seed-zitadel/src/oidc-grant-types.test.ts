import { describe, expect, it } from 'vitest';

import { ensureGrantTypes } from './oidc-grant-types.js';
import type { AppInfo } from './zitadel-client.js';

const CODE = 'OIDC_GRANT_TYPE_AUTHORIZATION_CODE';
const REFRESH = 'OIDC_GRANT_TYPE_REFRESH_TOKEN';

const app = (grantTypes: string[]): AppInfo => ({
  id: 'app-1',
  clientId: 'client-1',
  accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
  authMethodType: 'OIDC_AUTH_METHOD_TYPE_BASIC',
  grantTypes,
  redirectUris: [],
  postLogoutRedirectUris: [],
});

function harness() {
  const repaired: string[] = [];
  const changes: string[] = [];
  return {
    repaired,
    changes,
    api: {
      setOidcAppGrantTypes: (_p: string, appId: string) => {
        repaired.push(appId);
        return Promise.resolve();
      },
    },
    changed: (m: string) => changes.push(m),
  };
}

describe('ensureGrantTypes', () => {
  it('gives the refresh token grant back to an app an update left with the code grant only', async () => {
    const h = harness();
    await ensureGrantTypes({ ...h, projectId: 'p1', name: 'workspace', app: app([CODE]) });
    expect(h.repaired).toEqual(['app-1']);
    expect(h.changes.join('\n')).toMatch(
      /grant types of OIDC app "workspace".*was OIDC_GRANT_TYPE_AUTHORIZATION_CODE/,
    );
  });

  it('calls ZITADEL no more when both grants are there (an update that changes nothing is an error)', async () => {
    const h = harness();
    await ensureGrantTypes({ ...h, projectId: 'p1', name: 'workspace', app: app([REFRESH, CODE]) });
    expect(h.repaired).toEqual([]);
    expect(h.changes).toEqual([]);
  });
});
