import { describe, expect, it } from 'vitest';

import { ensureClientSecret } from './oidc-client-secret.js';
import type { AppInfo } from './zitadel-client.js';

const app = (
  authMethodType: string,
  clientSecret?: string,
): AppInfo & { clientSecret?: string } => ({
  id: 'app-1',
  clientId: 'client-1',
  accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
  authMethodType,
  grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
  redirectUris: [],
  postLogoutRedirectUris: [],
  ...(clientSecret ? { clientSecret } : {}),
});

/** Records the order of every ZITADEL call and save, so a test can see the secret is saved before the switch. */
function harness() {
  const events: string[] = [];
  let next = 0;
  const api = {
    generateOidcClientSecret: (_p: string, appId: string) => {
      events.push(`generate ${appId}`);
      next += 1;
      return Promise.resolve(`generated-${next}`);
    },
    setOidcAppSecretBasic: (_p: string, appId: string) => {
      events.push(`basic ${appId}`);
      return Promise.resolve();
    },
  };
  const changes: string[] = [];
  const save = (secret: string) => {
    events.push(`save ${secret}`);
    return Promise.resolve();
  };
  return { api, events, changes, save, changed: (m: string) => changes.push(m) };
}

describe('ensureClientSecret', () => {
  it('saves the secret a just-created app came with and calls ZITADEL no more', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_BASIC', 'from-create'),
      saved: undefined,
    });
    expect(h.events).toEqual(['save from-create']);
  });

  it('keeps the saved secret of a confidential app: a rerun never rotates it', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_BASIC'),
      saved: 'kept',
    });
    expect(h.events).toEqual(['save kept']);
    expect(h.changes).toEqual([]);
  });

  it('converts a public app: generates and saves a secret BEFORE switching it to client secret basic', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_NONE'),
      saved: undefined,
    });
    expect(h.events).toEqual(['generate app-1', 'save generated-1', 'basic app-1']);
    expect(h.changes.join('\n')).toMatch(/workspace.*confidential/);
  });

  it('converts a public app even when a secret is saved (it cannot be the app secret yet)', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_NONE'),
      saved: 'stale',
    });
    expect(h.events).toEqual(['generate app-1', 'save generated-1', 'basic app-1']);
  });

  it('gives a confidential app with no saved secret a new one, without touching its auth method', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'Business OS portal',
      app: app('OIDC_AUTH_METHOD_TYPE_BASIC'),
      saved: undefined,
    });
    expect(h.events).toEqual(['generate app-1', 'save generated-1']);
    expect(h.changes.join('\n')).toMatch(/new client secret.*Business OS portal/);
    // The running BFFs still hold the replaced secret: the operator must recreate them.
    expect(h.changes.join('\n')).toMatch(/recreate the workspace and portal/);
  });

  it('switches an app on another secret method (post, private key JWT) to basic', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_POST'),
      saved: 'kept',
    });
    expect(h.events).toEqual(['generate app-1', 'save generated-1', 'basic app-1']);
  });

  it('leaves the app public when saving the new secret fails', async () => {
    const h = harness();
    await expect(
      ensureClientSecret({
        ...h,
        projectId: 'p1',
        name: 'workspace',
        app: app('OIDC_AUTH_METHOD_TYPE_NONE'),
        saved: undefined,
        save: () => Promise.reject(new Error('disk full')),
      }),
    ).rejects.toThrow('disk full');
    expect(h.events).toEqual(['generate app-1']);
  });

  it('never puts the secret in a change line', async () => {
    const h = harness();
    await ensureClientSecret({
      ...h,
      projectId: 'p1',
      name: 'workspace',
      app: app('OIDC_AUTH_METHOD_TYPE_NONE'),
      saved: undefined,
    });
    expect(h.changes.join('\n')).not.toContain('generated-1');
  });
});
