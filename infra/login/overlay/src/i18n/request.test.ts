import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

// ZITADEL v4.20.8's built-in hosted login catalog. The API returns it, merged under any instance or
// organization texts, as the "custom" translations for every locale, even on a fresh instance.
const zitadelCatalog: Record<string, Record<string, any>> = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../internal/query/v2-default.json"), "utf8"),
);

const state = vi.hoisted(() => ({ locale: "en", hosted: undefined as Record<string, any> | undefined }));

vi.mock("next-intl/server", () => ({ getRequestConfig: (fn: unknown) => fn }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "NEXT_LOCALE" ? { value: state.locale } : undefined) }),
  headers: async () => new Headers(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: () => ({ serviceConfig: { baseUrl: "https://zitadel.test" } }),
}));

vi.mock("@/lib/server/zitadel", () => ({
  getAllowedLanguages: async () => ({ allowedLanguages: [], defaultLanguage: "en" }),
  getHostedLoginTranslation: async ({ locale }: { locale: string }) => state.hosted ?? zitadelCatalog[locale],
}));

async function messagesFor(locale: string, hosted?: Record<string, any>) {
  state.locale = locale;
  state.hosted = hosted;
  const { default: requestConfig } = await import("./request");
  const config = await (requestConfig as unknown as (params: unknown) => Promise<{ locale: string; messages: any }>)({
    requestLocale: Promise.resolve(undefined),
  });
  expect(config.locale).toBe(locale);
  return config.messages;
}

describe("Login V2 message resolution for a non-English locale", () => {
  beforeEach(() => {
    state.hosted = undefined;
  });

  test("a key that neither the locale file nor ZITADEL's catalog has falls back to English per key", async () => {
    const messages = await messagesFor("de");

    expect(zitadelCatalog.de.pending).toBeUndefined();
    expect(messages.pending.title).toBe("Account pending verification");
    // other namespaces stay German
    expect(messages.otp.set.title).toBe(zitadelCatalog.de.otp.set.title);
    expect(messages.otp.set.title).not.toBe(zitadelCatalog.en.otp.set.title);
  });

  test("ZITADEL's catalog wins over the bundled locale file", async () => {
    const messages = await messagesFor("de", { otp: { set: { title: "from the catalog" } } });

    expect(messages.otp.set.title).toBe("from the catalog");
  });
});
