import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CSP_HEADER } from '@/lib/csp';
import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';

import { config, proxy } from './proxy';

/** The request header a layout reads, as Next.js hands it on from the proxy. */
const forwarded = (url: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(url, { headers })).headers.get(
    `x-middleware-request-${REQUESTED_PATH_HEADER}`,
  );

/** The policy the browser enforces for a page load. */
const policyFor = (url: string) => proxy(new NextRequest(url)).headers.get(CSP_HEADER) ?? '';

const scriptSrc = (policy: string) =>
  policy.split('; ').find((directive) => directive.startsWith('script-src'));

describe('the proxy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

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

  it('gives the render and the browser the same policy, with a nonce', () => {
    const response = proxy(new NextRequest('https://portal.localhost/inbox'));
    const policy = response.headers.get(CSP_HEADER);
    expect(policy).toBe(response.headers.get(`x-middleware-request-${CSP_HEADER}`));
    expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}==' 'strict-dynamic'(;| )/);
    expect(scriptSrc(policy!)).not.toContain("'unsafe-inline'");
  });

  it('makes a new nonce for every request', () => {
    expect(policyFor('https://portal.localhost/inbox')).not.toBe(
      policyFor('https://portal.localhost/inbox'),
    );
  });

  it('names the issuer read at run time in form-action', () => {
    vi.stubEnv('OIDC_ISSUER', 'https://auth.example.com/');
    expect(policyFor('https://portal.localhost/inbox')).toContain(
      "form-action 'self' https://auth.example.com;",
    );
    vi.stubEnv('OIDC_ISSUER', '');
    const policy = policyFor('https://portal.localhost/inbox');
    expect(policy).toContain("form-action 'self';");
    expect(policy).not.toContain('https:;');
  });

  it('forwards the requested page without the RSC query', () => {
    expect(forwarded('https://portal.localhost/projects/7?tab=files&_rsc=abc12')).toBe(
      '/projects/7?tab=files',
    );
  });

  it.each([
    '/inbox/ee82db59',
    '/',
    '/projects/7?tab=files',
    '/auth/error?code=idp_error',
    // The sign-out confirmation page posts to /auth/logout, which redirects to the issuer.
    '/auth/logout',
  ])('runs for the page %s', (path) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true);
  });

  it.each([
    '/_next/static/chunks/main.js',
    '/_next/static/media/pdf.worker.min.00czzmh8_jroh.mjs',
    '/_next/image?url=x',
    '/auth/login',
    '/auth/callback?code=x',
    '/favicon.ico',
    '/api/files/f-1',
    '/invoices/2f0c/document/preview',
    '/quotations/q1/versions/v1/document/preview',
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

describe('portal dev menu form policy', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['1', '0'])('allows the workspace destination only with dev tools=%s', (flag) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_DEV_TOOLS', flag);
    vi.stubEnv('WORKSPACE_PUBLIC_URL', 'https://workspace.bos.test');
    vi.stubEnv('OIDC_ISSUER', 'https://auth.bos.test');
    const policy = proxy(new NextRequest('https://portal.bos.test/')).headers.get(
      'content-security-policy',
    );
    expect(policy?.split('; ').find((d) => d.startsWith('form-action'))).toBe(
      "form-action 'self' https://auth.bos.test" +
        (flag === '1' ? ' https://workspace.bos.test' : ''),
    );
    expect(policy).toContain("connect-src 'self';");
    expect(policy).not.toContain('unsafe-eval');
  });
});
