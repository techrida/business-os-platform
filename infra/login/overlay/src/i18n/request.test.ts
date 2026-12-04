import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LANGS } from '@/lib/i18n';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// ZITADEL v4.20.8's built-in hosted login catalog. The API returns it, merged under any instance or
// organization texts, as the "custom" translations for every locale, even on a fresh instance.
const zitadelCatalog: Record<string, Record<string, any>> = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../internal/query/v2-default.json'), 'utf8'),
);

const state = vi.hoisted(() => ({
  locale: 'en',
  hosted: undefined as Record<string, any> | undefined,
}));

vi.mock('next-intl/server', () => ({ getRequestConfig: (fn: unknown) => fn }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'NEXT_LOCALE' ? { value: state.locale } : undefined),
  }),
  headers: async () => new Headers(),
}));

vi.mock('@/lib/server/service-url', () => ({
  getServiceConfig: () => ({ serviceConfig: { baseUrl: 'https://zitadel.test' } }),
}));

vi.mock('@/lib/server/zitadel', () => ({
  getAllowedLanguages: async () => ({ allowedLanguages: [], defaultLanguage: 'en' }),
  getHostedLoginTranslation: async ({ locale }: { locale: string }) =>
    state.hosted ?? zitadelCatalog[locale],
}));

async function messagesFor(locale: string, hosted?: Record<string, any>) {
  state.locale = locale;
  state.hosted = hosted;
  const { default: requestConfig } = await import('./request');
  const config = await (
    requestConfig as unknown as (params: unknown) => Promise<{ locale: string; messages: any }>
  )({
    requestLocale: Promise.resolve(undefined),
  });
  expect(config.locale).toBe(locale);
  return config.messages;
}

describe('Login V2 message resolution for a non-English locale', () => {
  beforeEach(() => {
    state.hosted = undefined;
  });

  test("a key that neither the locale file nor ZITADEL's catalog has falls back to English per key", async () => {
    const messages = await messagesFor('de');

    expect(zitadelCatalog.de.pending).toBeUndefined();
    expect(messages.pending.title).toBe('Account pending verification');
    // other namespaces stay German
    expect(messages.otp.set.title).toBe(zitadelCatalog.de.otp.set.title);
    expect(messages.otp.set.title).not.toBe(zitadelCatalog.en.otp.set.title);
  });

  test("ZITADEL's catalog wins over the bundled locale file", async () => {
    const messages = await messagesFor('de', { otp: { set: { title: 'from the catalog' } } });

    expect(messages.otp.set.title).toBe('from the catalog');
  });
});

// Texts of the TOTP setup page that Business OS wrote or reworded (PROD-U28, PROD-U31).
const TOTP_SETUP_KEYS = [
  'otp.set.totpRegisterDescription',
  'otp.set.setupKeyLabel',
  'otp.set.openInApp',
  'otp.set.alreadySetUp',
  'otp.submitsWhenComplete',
  'bosAuth.copy',
  'bosAuth.copied',
] as const;

function lookup(messages: any, key: string): unknown {
  return key.split('.').reduce((node, part) => node?.[part], messages);
}

describe('TOTP setup page texts', () => {
  beforeEach(() => {
    state.hosted = undefined;
  });

  test('English shows the Business OS wording', async () => {
    const messages = await messagesFor('en');

    expect(lookup(messages, 'otp.set.totpRegisterDescription')).toBe(
      'Scan the QR code with your authenticator app, then enter the six-digit code it shows.',
    );
    for (const key of TOTP_SETUP_KEYS) {
      expect(lookup(messages, key), key).toEqual(expect.any(String));
    }
  });

  const otherLocales = LANGS.map((lang) => lang.code).filter((code) => code !== 'en');

  test('every shipped language is covered', () => {
    expect(otherLocales.sort()).toEqual(
      Object.keys(zitadelCatalog)
        .filter((code) => code !== 'en')
        .sort(),
    );
  });

  test.each(otherLocales)(
    '%s translates them instead of showing English or the old meaning',
    async (locale) => {
      const english = await messagesFor('en');
      const messages = await messagesFor(locale);

      for (const key of TOTP_SETUP_KEYS) {
        const text = lookup(messages, key);
        expect(text, `${locale} ${key}`).toEqual(expect.any(String));
        expect((text as string).trim(), `${locale} ${key}`).not.toBe('');
        expect(text, `${locale} ${key} is English`).not.toBe(lookup(english, key));
      }
      // the old text told people to open the otpauth URL by hand
      expect(lookup(messages, 'otp.set.totpRegisterDescription'), locale).not.toBe(
        zitadelCatalog[locale].otp.set.totpRegisterDescription,
      );
    },
  );
});

// Texts of the sign-in recovery paths (PROD-U33). They live in locales/en.json and de.json under a
// namespace ZITADEL's catalog does not define, so the catalog cannot replace them.
const RECOVERY_TEXTS: Record<string, string> = {
  'bosRecovery.usePasswordInstead': 'Use password instead',
  'bosRecovery.forgotPassword': 'Forgot password?',
  'bosRecovery.couldNotSendResetLink': 'Could not send the reset email. Please try again.',
  'bosRecovery.passwordSaved': 'Your new password is saved.',
  'bosRecovery.totpAfterReset':
    'Your new password is saved. Enter the code from your authenticator app to sign in.',
  'bosRecovery.lostAuthenticator': 'Lost your authenticator?',
  'bosRecovery.lostAuthenticatorHelp':
    'Ask your founder or an admin to reset your two-step sign-in. You can then set up a new authenticator.',
};

describe('sign-in recovery texts', () => {
  beforeEach(() => {
    state.hosted = undefined;
  });

  test("ZITADEL's catalog does not define the namespace", () => {
    for (const locale of Object.keys(zitadelCatalog)) {
      expect(zitadelCatalog[locale].bosRecovery, locale).toBeUndefined();
    }
  });

  test('English shows the Business OS wording', async () => {
    const messages = await messagesFor('en');

    for (const [key, text] of Object.entries(RECOVERY_TEXTS)) {
      expect(lookup(messages, key), key).toBe(text);
    }
  });

  test('German translates them', async () => {
    const messages = await messagesFor('de');

    for (const [key, text] of Object.entries(RECOVERY_TEXTS)) {
      const german = lookup(messages, key);
      expect(german, key).toEqual(expect.any(String));
      expect((german as string).trim(), key).not.toBe('');
      expect(german, `${key} is English`).not.toBe(text);
    }
  });

  test('another language falls back to English', async () => {
    const messages = await messagesFor('fr');

    for (const [key, text] of Object.entries(RECOVERY_TEXTS)) {
      expect(lookup(messages, key), key).toBe(text);
    }
  });
});
