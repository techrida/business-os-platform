import 'server-only';

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export const CMS_COOKIE_NAME = 'bos_docs_cms_session';
export const CMS_SESSION_TTL_SECONDS = 60 * 60 * 24;

const DEFAULT_DEV_PASSWORD = ['Crestia', '@', '123'].join('');
const SESSION_KEY_DOMAIN = 'bos-docs-cms-session-v1';

interface SessionPayload {
  v: 1;
  iat: number;
  exp: number;
}

export interface CmsSessionInfo {
  authenticated: true;
  expiresAt: number;
}

function getConfiguredPassword(): string | null {
  const configured = process.env.DOCS_EDIT_PASSWORD;
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return DEFAULT_DEV_PASSWORD;
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function getSigningKey(): Buffer | null {
  const explicitSecret = process.env.DOCS_EDIT_SESSION_SECRET;
  const baseSecret =
    explicitSecret !== undefined && explicitSecret.length > 0
      ? explicitSecret
      : getConfiguredPassword();
  if (!baseSecret) return null;
  return createHmac('sha256', SESSION_KEY_DOMAIN).update(baseSecret, 'utf8').digest();
}

function signPayload(encodedPayload: string): string | null {
  const key = getSigningKey();
  if (!key) return null;
  return createHmac('sha256', key).update(encodedPayload, 'utf8').digest('base64url');
}

export function verifyCmsPassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return false;
  }
  const expected = getConfiguredPassword();
  if (!expected) {
    return false;
  }
  const expectedDigest = sha256Digest(expected);
  const candidateDigest = sha256Digest(candidate);
  return timingSafeEqual(expectedDigest, candidateDigest);
}

export function createCmsSessionToken(nowMs: number = Date.now()): {
  token: string;
  expiresAt: number;
} {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + CMS_SESSION_TTL_SECONDS;
  const payload: SessionPayload = { v: 1, iat, exp };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encoded);
  if (!signature) {
    throw new Error('DOCS_EDIT_PASSWORD must be configured in production');
  }
  return {
    token: `${encoded}.${signature}`,
    expiresAt: exp * 1000,
  };
}

export function verifyCmsSessionToken(
  token: string | undefined,
  nowMs: number = Date.now(),
): { valid: true; expiresAt: number } | { valid: false } {
  if (!token) {
    return { valid: false };
  }
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0 || dotIndex !== token.lastIndexOf('.')) {
    return { valid: false };
  }

  const encoded = token.slice(0, dotIndex);
  const providedSig = token.slice(dotIndex + 1);
  if (encoded.length === 0 || providedSig.length === 0) {
    return { valid: false };
  }

  const expectedSig = signPayload(encoded);
  if (!expectedSig) {
    return { valid: false };
  }
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false };
  }
  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { valid: false };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { valid: false };
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    typeof record.iat !== 'number' ||
    typeof record.exp !== 'number' ||
    !Number.isFinite(record.iat) ||
    !Number.isFinite(record.exp)
  ) {
    return { valid: false };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (record.exp <= nowSec || record.iat > nowSec + 60) {
    return { valid: false };
  }

  return { valid: true, expiresAt: record.exp * 1000 };
}

export function isSecureRequest(req: Request): boolean {
  const forwardedProto = req.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
    return first === 'https';
  }
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}

export function getCmsSessionCookieOptions(req: Request, maxAge: number = CMS_SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: isSecureRequest(req),
    maxAge,
  };
}

export async function requireCmsSession(): Promise<CmsSessionInfo | null> {
  const store = await cookies();
  const token = store.get(CMS_COOKIE_NAME)?.value;
  const result = verifyCmsSessionToken(token);
  if (!result.valid) {
    return null;
  }
  return {
    authenticated: true,
    expiresAt: result.expiresAt,
  };
}

export async function requireCmsApiSession(): Promise<NextResponse | null> {
  const session = await requireCmsSession();
  if (!session) {
    return NextResponse.json(
      { error: 'Unauthorized. Sign in at /docs/edit to access the Docs CMS.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return null;
}
