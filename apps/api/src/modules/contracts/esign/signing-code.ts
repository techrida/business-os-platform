import { randomInt, timingSafeEqual } from 'node:crypto';

import type { CoreConfig } from '../../../platform/config/config';
import type { FieldCipher } from '../../../platform/crypto/field-cipher';
import { SmtpEmailProvider, type EmailProvider } from '../../../platform/notify/email.provider';

export const SIGNING_CODE_MAILER = Symbol('SIGNING_CODE_MAILER');
/** Tests bind a fixed code here; production uses `generateSigningCode`. */
export const SIGNING_CODE_GENERATOR = Symbol('SIGNING_CODE_GENERATOR');
/** Short request bounds: this route waits for the one-time code email. */
export const SIGNING_CODE_SMTP_TIMEOUTS = {
  connection: 5000,
  greeting: 5000,
  socket: 10000,
} as const;

export function generateSigningCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashSigningCode(
  cipher: Pick<FieldCipher, 'fingerprint'>,
  signerId: string,
  code: string,
): Buffer {
  return Buffer.from(
    cipher.fingerprint(`contract-signing-code:${signerId.toLowerCase()}:${code}`),
    'utf8',
  );
}

export function verifySigningCode(
  cipher: Pick<FieldCipher, 'fingerprint'>,
  signerId: string,
  code: string,
  stored: Buffer,
): boolean {
  const candidate = hashSigningCode(cipher, signerId, code);
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return '…';
  const local = email.slice(0, at);
  const shown = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${shown}…@${email.slice(at + 1)}`;
}

export function signingCodeMailerFactory(config: CoreConfig): EmailProvider {
  return new SmtpEmailProvider({
    SMTP_URL: config.SMTP_URL,
    MAIL_FROM: config.MAIL_FROM,
    SMTP_CONNECTION_TIMEOUT_MS: SIGNING_CODE_SMTP_TIMEOUTS.connection,
    SMTP_GREETING_TIMEOUT_MS: SIGNING_CODE_SMTP_TIMEOUTS.greeting,
    SMTP_SOCKET_TIMEOUT_MS: SIGNING_CODE_SMTP_TIMEOUTS.socket,
  });
}
