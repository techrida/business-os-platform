// Company website (0985): a normalised http(s) URL. A bare domain gets https://; other schemes are refused, so a
// stored website is always safe to render as an external link.
import { z } from 'zod';

export const MAX_WEBSITE_LENGTH = 300;

/**
 * The canonical form of a website typed by a person, or null when it is not a valid http(s) URL. Trims, adds
 * https:// to a bare domain (example.com, www.example.com, example.com:8080), refuses control characters, whitespace
 * inside the address, credentials and every scheme other than http/https, and bounds the result to
 * MAX_WEBSITE_LENGTH.
 */
export function normalizeWebsite(raw: string): string | null {
  const text = raw.trim();
  if (text === '' || text.length > MAX_WEBSITE_LENGTH) return null;
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\s\u0000-\u001F\u007F]/.test(text)) return null;
  // A cell a spreadsheet would run as a formula is never a website address.
  if (/^[=+\-@\t\r]/.test(text)) return null;
  let candidate = text;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    // A bare `scheme:` (javascript:, mailto:, data:) is refused; a host:port (`example.com:8080`, `localhost:3000`)
    // is a bare domain and gets https://.
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(candidate)?.[1]?.toLowerCase();
    if (scheme !== undefined && !scheme.includes('.') && scheme !== 'localhost') return null;
    candidate = candidate.startsWith('//') ? `https:${candidate}` : `https://${candidate}`;
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname === '') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.href.length > MAX_WEBSITE_LENGTH) return null;
  return url.href;
}

/** A website address as the API stores it: normalised http(s)://..., up to MAX_WEBSITE_LENGTH characters. */
export const WebsiteSchema = z
  .string()
  .trim()
  .min(1, 'enter a website address')
  .max(MAX_WEBSITE_LENGTH, `a website address can be up to ${MAX_WEBSITE_LENGTH} characters`)
  .transform((value, ctx) => {
    const normalized = normalizeWebsite(value);
    if (normalized === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'enter a website address like example.com or https://example.com',
      });
      return value;
    }
    return normalized;
  });
export type Website = z.infer<typeof WebsiteSchema>;
