import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import nextConfig from '../../../../next.config';

// The old /admin pages became static redirects in next.config.ts: Next answers them before any page renders, and a
// config redirect keeps the query string, so an old link's filters still travel (checked in the browser by
// e2e/p7/platform/lazy-editor.spec.ts).
describe('/admin redirects to /settings', () => {
  it('every old admin path redirects to its Settings page, temporarily', async () => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    const expected: ReadonlyArray<readonly [string, string]> = [
      ['/admin', '/settings'],
      ['/admin/access', '/settings/access'],
      ['/admin/roles', '/settings/access/roles'],
      ['/admin/settings', '/settings'],
      ['/admin/users', '/settings/users'],
      ['/admin/users/new', '/settings/users/new'],
      ['/admin/workflows', '/settings/workflows'],
      ['/admin/departments', '/settings/departments'],
    ];
    for (const [source, destination] of expected) {
      expect(redirects, source).toContainEqual({ source, destination, permanent: false });
    }

    const pages = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? pages(join(dir, entry.name))
          : entry.name === 'page.tsx' || entry.name === 'layout.tsx'
            ? [join(dir, entry.name)]
            : [],
      );
    expect(existsSync(__dirname)).toBe(true);
    expect(pages(__dirname)).toEqual([]);
  });
});

describe('next.config.ts static redirects', () => {
  it('redirects legacy Organisation, Department and roles routes to Settings with temporary (307) status', async () => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    const bySource = new Map(redirects.map((rule) => [rule.source, rule]));

    expect(bySource.size).toBe(redirects.length);
    for (const rule of redirects) {
      expect(rule.permanent, rule.source).toBe(false);
    }

    const expected: ReadonlyArray<readonly [string, string]> = [
      ['/settings/roles', '/settings/access/roles'],
      ['/settings/organization', '/settings/organisation'],
      ['/organisation', '/settings/organisation'],
      ['/organization', '/settings/organisation'],
      ['/organisation/departments', '/settings/departments'],
      ['/organisation/departments/:path*', '/settings/departments/:path*'],
      ['/organization/departments', '/settings/departments'],
      ['/organization/departments/:path*', '/settings/departments/:path*'],
      ['/organisation/department', '/settings/departments'],
      ['/organization/department', '/settings/departments'],
      ['/organisation/users', '/settings/users'],
      ['/organisation/users/:path*', '/settings/users/:path*'],
      ['/organization/users', '/settings/users'],
      ['/organization/users/:path*', '/settings/users/:path*'],
      ['/organisation/access', '/settings/access'],
      ['/organisation/access/:path*', '/settings/access/:path*'],
      ['/organization/access', '/settings/access'],
      ['/organization/access/:path*', '/settings/access/:path*'],
      ['/organisation/roles', '/settings/access/roles'],
      ['/organization/roles', '/settings/access/roles'],
      ['/organisation/workflows', '/settings/workflows'],
      ['/organization/workflows', '/settings/workflows'],
      ['/department', '/settings/departments'],
      ['/departments', '/settings/departments'],
      ['/departments/:path*', '/settings/departments/:path*'],
    ];

    for (const [source, destination] of expected) {
      expect(bySource.get(source)?.destination, source).toBe(destination);
    }

    // Every non-wildcard destination must resolve to a real page under app/(app).
    const appRoot = join(process.cwd(), 'src', 'app', '(app)');
    for (const rule of redirects) {
      if (rule.destination.includes(':')) continue;
      expect(existsSync(join(appRoot, rule.destination, 'page.tsx')), rule.destination).toBe(true);
    }
  });
});
