import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';

import { config, proxy } from './proxy';

/** The request header a layout reads, as Next.js hands it on from the proxy. */
const forwarded = (url: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(url, { headers })).headers.get(
    `x-middleware-request-${REQUESTED_PATH_HEADER}`,
  );

describe('the proxy', () => {
  it('hands the layout the path and query that were asked for, a literal % included', () => {
    expect(forwarded('https://portal.localhost/inbox/ee82db59?tab=history')).toBe(
      '/inbox/ee82db59?tab=history',
    );
    expect(forwarded('https://portal.localhost/files/100%25?q=50%25')).toBe(
      '/files/100%25?q=50%25',
    );
  });

  it('overwrites a value the browser sent itself', () => {
    expect(
      forwarded('https://portal.localhost/projects/7', {
        [REQUESTED_PATH_HEADER]: '//evil.example',
      }),
    ).toBe('/projects/7');
  });

  it.each(['/inbox/ee82db59', '/', '/projects/7?tab=files'])('runs for the page %s', (path) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true);
  });

  it.each([
    '/_next/static/chunks/main.js',
    '/_next/image?url=x',
    '/auth/login',
    '/auth/callback?code=x',
    '/favicon.ico',
    '/api/files/f-1',
  ])('skips %s', (path) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(false);
  });

  // Next buffers the body of a request the proxy runs for and cuts it off past 10 MiB, so an
  // upload must never reach the proxy, whichever route receives it.
  it.each([{ 'content-length': '15728640' }, { 'transfer-encoding': 'chunked' }])(
    'leaves a request with a body alone (%o)',
    (headers) => {
      expect(unstable_doesMiddlewareMatch({ config, url: '/vendor/bills/new/file', headers })).toBe(
        false,
      );
    },
  );
});
