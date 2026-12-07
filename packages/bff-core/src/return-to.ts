/** Only a parse base: the origin check below compares against it, so its host is never seen. */
const RETURN_TO_BASE = 'https://app.invalid';
const MAX_RETURN_TO_LENGTH = 2048;
/** More nested percent-encoding than this is not a real link; refuse it. */
const MAX_DECODE_ROUNDS = 4;

/**
 * True for a same-origin path: one leading `/`, then no second `/`, no backslash anywhere and no
 * control characters. Browsers treat `//host` and `/\host` as a different host, and silently
 * drop tabs and newlines, which would turn `/\t/evil` into `//evil`.
 */
function isLocalPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (ch === '\\' || code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

/**
 * Returns `raw` if it is a same-origin relative path, else `/`. Used for post-login redirects,
 * where an attacker-controlled value would otherwise be an open redirect.
 *
 * Every percent-decoded layer is checked too (`/%2f%2fevil`, `/%5cevil`), because a proxy or a
 * later redirect may decode the value again. The URL-normalised result is checked last, since
 * dot segments can collapse a harmless-looking input (`/a/..//evil`) into `//evil`.
 */
export function safeReturnTo(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RETURN_TO_LENGTH) return '/';
  if (!isLocalPathAtEveryDecoding(raw)) return '/';

  let url: URL;
  try {
    url = new URL(raw, RETURN_TO_BASE);
  } catch {
    return '/';
  }
  if (url.origin !== RETURN_TO_BASE) return '/';
  const normalised = url.pathname + url.search + url.hash;
  // Normalising percent-encodes spaces and non-ASCII, so the answer can outgrow the limit; refuse it here, or the
  // callback's second check would refuse it there.
  if (normalised.length > MAX_RETURN_TO_LENGTH) return '/';
  // Normalising can expose a new prefix: `/.%2e/%2fevil` becomes `/%2fevil`, which decodes to
  // `//evil`. So the output gets the same layered check as the input.
  return isLocalPathAtEveryDecoding(normalised) ? normalised : '/';
}

/**
 * Where a signed-out visitor goes to sign in: the login route, with the page they asked for as `returnTo` when it
 * passes `safeReturnTo`, else `fallback`.
 */
export function signInPath(requested: string | null, fallback = '/'): string {
  const path = safeReturnTo(requested);
  return `/auth/login?returnTo=${encodeURIComponent(path === '/' ? fallback : path)}`;
}

const ESCAPE_RUN = /(?:%[0-9A-Fa-f]{2})+/g;
/** An encoded `#`, `.`, `?` or `\`, or `%25` followed by two hex digits (an escape of an escape). */
const HIDDEN_STRUCTURE = /%(?:2[3Ee]|3[Ff]|5[Cc])|%25[0-9A-Fa-f]{2}/;

/**
 * One layer of percent-decoding that keeps a literal `%` (one not followed by two hex digits, such as the
 * `%` that `%25` decodes to) as it is. Each run of escapes decodes as UTF-8.
 *
 * In the path, a run that is not valid UTF-8 (`%E0%A4`, the overlong `/` `%C0%AF`) makes the answer null, so
 * the value is refused rather than guessed at. In the query and fragment, which cannot change where a link
 * goes, such a run is data (`?q=50%25cash` decodes to `?q=50%cash`, whose `%ca` is not an escape); only its
 * ASCII escapes are decoded, so a control character or `/` hidden in it is still seen.
 */
function decodePercentLayer(value: string): string | null {
  const cut = value.search(/[?#]/);
  const path = cut === -1 ? value : value.slice(0, cut);
  const rest = cut === -1 ? '' : value.slice(cut);
  // Only full decoding is modelled. A decoder that decodes some escapes and not others (decodeURI, a proxy that
  // decodes unreserved characters only) could turn an encoded `?`, `#`, `.` or `\`, or an escape of an escape,
  // into structure in an order we never checked. A path has no honest need for those, so they are refused.
  if (HIDDEN_STRUCTURE.test(path)) return null;
  let decodedPath: string;
  try {
    decodedPath = path.replace(ESCAPE_RUN, (run) => decodeURIComponent(run));
  } catch {
    return null;
  }
  const decodedRest = rest.replace(ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9A-Fa-f]/g, (escape) =>
        String.fromCharCode(parseInt(escape.slice(1), 16)),
      );
    }
  });
  return decodedPath + decodedRest;
}

/** The value resolved against the fixed base, as a browser would: dot segments gone. Null if it leaves the base. */
function normalisedPath(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value, RETURN_TO_BASE);
  } catch {
    return null;
  }
  return url.origin === RETURN_TO_BASE ? url.pathname + url.search + url.hash : null;
}

/**
 * True when `ok` holds for every form a later decoder or URL parser could make of the value: each percent-decoded
 * layer and each normalised one, reached in any order. Order matters: `/x%252fy/%252e%252e/%252f%252fevil` stays
 * local when decoded twice and then normalised, but decode, normalise, decode gives `//evil`. False too when a path
 * escape is not valid UTF-8, a form leaves the fixed base, or decoding has not settled after `MAX_DECODE_ROUNDS`.
 */
export function everyReachableForm(value: string, ok: (form: string) => boolean): boolean {
  const seen = new Set<string>();
  let frontier = [value];
  for (let round = 0; frontier.length > 0; round++) {
    const next: string[] = [];
    for (const form of frontier) {
      const normal = normalisedPath(form);
      if (normal === null) return false;
      for (const shape of [form, normal]) {
        if (!ok(shape)) return false;
        if (seen.has(shape)) continue;
        seen.add(shape);
        const decoded = decodePercentLayer(shape);
        if (decoded === null) return false;
        if (decoded !== shape) next.push(decoded);
      }
    }
    if (next.length > 0 && round >= MAX_DECODE_ROUNDS) return false;
    frontier = next;
  }
  return true;
}

/** `isLocalPath` holds for every decoded and normalised form of the value (`everyReachableForm`). */
function isLocalPathAtEveryDecoding(value: string): boolean {
  return everyReachableForm(value, isLocalPath);
}
