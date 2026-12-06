// Unit test of the security routes' step-up (PROD-U34): starting or replacing the authenticator app and every removal
// need a recent sign-in, proved by the ID token in x-bos-id-token for the access token's own user, exactly as
// approvals do (platform/auth/step-up.ts). The password change, the password link, verify and the read do not.
import { HttpException } from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedRequest } from '../../platform/auth/claims';
import type { JwtVerifier } from '../../platform/auth/jwt-verifier';
import { MySecurityController } from './my-security.controller';
import type { MySecurityService } from './my-security.service';

const SUB = '312345678901234567';
const TOKEN = 'aaa.bbb.ccc';

const service = {
  get: vi.fn(),
  changePassword: vi.fn(),
  sendPasswordLink: vi.fn(),
  startAuthenticatorApp: vi.fn(),
  verifyAuthenticatorApp: vi.fn(),
  removeAuthenticatorApp: vi.fn(),
  removeSecurityKey: vi.fn(),
  removePasskey: vi.fn(),
  addKeyLink: vi.fn(),
  signInCheck: vi.fn(),
};
let authTime: number | null;
let sid: string | undefined;
const verifier = {
  verifyIdToken: vi.fn((_token: string, sub: string) =>
    sub === SUB && authTime !== null
      ? Promise.resolve({ auth_time: authTime, sid })
      : Promise.reject(new Error('bad token')),
  ),
};
const controller = new MySecurityController(
  service as unknown as MySecurityService,
  verifier as unknown as JwtVerifier,
  300,
);
const req = { auth: { userId: SUB } } as unknown as AuthenticatedRequest;

const status = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (e: unknown) =>
      e instanceof HttpException
        ? `${e.getStatus()} ${(e.getResponse() as { code?: string }).code}`
        : String(e),
  );

beforeEach(() => {
  for (const fn of Object.values(service)) fn.mockReset().mockResolvedValue(undefined);
  verifier.verifyIdToken.mockClear();
  authTime = Math.floor(Date.now() / 1000) - 10;
  sid = 's-1';
});

const STEP_UP_ROUTES = [
  [
    'start or replace the authenticator app',
    (t?: string) => controller.startAuthenticatorApp({ replace: true }, req, t),
    'startAuthenticatorApp',
  ],
  [
    'remove the authenticator app',
    (t?: string) => controller.removeAuthenticatorApp(req, t),
    'removeAuthenticatorApp',
  ],
  [
    'remove a security key',
    (t?: string) => controller.removeSecurityKey('k-1', req, t),
    'removeSecurityKey',
  ],
  ['remove a passkey', (t?: string) => controller.removePasskey('p-1', req, t), 'removePasskey'],
  [
    'open the page that adds a key',
    (t?: string) => controller.addKeyLink('passkey', req, t),
    'addKeyLink',
  ],
] as const;

describe('step-up', () => {
  for (const [what, call, method] of STEP_UP_ROUTES) {
    it(`${what}: 401 step_up_required without a recent sign-in, and nothing runs`, async () => {
      expect(await status(call(undefined))).toBe('401 step_up_required');
      authTime = Math.floor(Date.now() / 1000) - 3600;
      expect(await status(call(TOKEN))).toBe('401 step_up_required');
      expect(service[method]).not.toHaveBeenCalled();
    });

    it(`${what}: runs with an ID token of the same user from a recent sign-in`, async () => {
      expect(await status(call(TOKEN))).toBe('resolved');
      expect(verifier.verifyIdToken).toHaveBeenCalledWith(TOKEN, SUB);
      expect(service[method]).toHaveBeenCalledTimes(1);
    });
  }

  it('passes the ids and body through unchanged', async () => {
    await controller.removeSecurityKey('k-9', req, TOKEN);
    await controller.removePasskey('p-9', req, TOKEN);
    await controller.startAuthenticatorApp({ replace: true }, req, TOKEN);
    expect(service.removeSecurityKey).toHaveBeenCalledWith('k-9');
    expect(service.removePasskey).toHaveBeenCalledWith('p-9');
    await controller.addKeyLink('security_key', req, TOKEN);
    expect(service.addKeyLink).toHaveBeenCalledWith('security_key');
    expect(service.startAuthenticatorApp).toHaveBeenCalledWith({ replace: true });
  });

  it('needs none for the read, the password change, the password link and the code check', async () => {
    await controller.get();
    await controller.changePassword({ currentPassword: 'a', newPassword: 'b' });
    await controller.sendPasswordLink();
    await controller.verifyAuthenticatorApp({ code: '123456' });
    expect(verifier.verifyIdToken).not.toHaveBeenCalled();
    expect(service.get).toHaveBeenCalled();
    expect(service.changePassword).toHaveBeenCalled();
    expect(service.sendPasswordLink).toHaveBeenCalled();
    expect(service.verifyAuthenticatorApp).toHaveBeenCalled();
  });
});

describe('caching', () => {
  it('the read and the start answer, which holds the secret, are no-store', () => {
    for (const route of [
      MySecurityController.prototype.get,
      MySecurityController.prototype.startAuthenticatorApp,
    ]) {
      expect(Reflect.getMetadata(HEADERS_METADATA, route)).toContainEqual({
        name: 'Cache-Control',
        value: 'no-store',
      });
    }
  });
});

describe('sign-in check (X-C06)', () => {
  it("judges the session named by the ID token's sid", async () => {
    service.signInCheck.mockResolvedValue({ result: 'fresh' });
    await expect(controller.signInCheck({ notBefore: 1000 }, req, TOKEN)).resolves.toEqual({
      result: 'fresh',
    });
    expect(verifier.verifyIdToken).toHaveBeenCalledWith(TOKEN, SUB);
    expect(service.signInCheck).toHaveBeenCalledWith('s-1', 1000);
  });

  it('without an ID token: rejected, no check', async () => {
    await expect(controller.signInCheck({ notBefore: 1000 }, req, undefined)).resolves.toEqual({
      result: 'rejected',
      reason: 'no_id_token',
    });
    expect(service.signInCheck).not.toHaveBeenCalled();
  });

  it('an ID token that fails verification: rejected, no check', async () => {
    authTime = null;
    await expect(controller.signInCheck({ notBefore: 1000 }, req, TOKEN)).resolves.toEqual({
      result: 'rejected',
      reason: 'id_token_invalid',
    });
    expect(service.signInCheck).not.toHaveBeenCalled();
  });

  it('an ID token without sid: rejected, no check', async () => {
    sid = undefined;
    await expect(controller.signInCheck({ notBefore: 1000 }, req, TOKEN)).resolves.toEqual({
      result: 'rejected',
      reason: 'no_session_id',
    });
    expect(service.signInCheck).not.toHaveBeenCalled();
  });

  it('a body without an integer notBefore is a 400', async () => {
    expect(await status(controller.signInCheck({ notBefore: 'x' }, req, TOKEN))).toBe(
      '400 bad_request',
    );
    expect(service.signInCheck).not.toHaveBeenCalled();
  });

  it('a request without a user id: rejected, no check', async () => {
    const anonymous = { auth: {} } as unknown as AuthenticatedRequest;
    await expect(controller.signInCheck({ notBefore: 1000 }, anonymous, TOKEN)).resolves.toEqual({
      result: 'rejected',
      reason: 'id_token_invalid',
    });
    expect(service.signInCheck).not.toHaveBeenCalled();
  });
});
