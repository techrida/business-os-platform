import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/settings/people/performance-templates',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({ listPerformanceTemplates: vi.fn() }));
vi.mock('@/lib/api-performance', () => ({
  ...api,
  getPerformanceTemplate: vi.fn(),
  createPerformanceTemplate: vi.fn(),
  savePerformanceTemplateVersion: vi.fn(),
  publishPerformanceTemplateVersion: vi.fn(),
}));

const { default: PerformanceTemplatesPage } = await import('./page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const USER = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const NOW = '2026-12-06T00:00:00.000Z';
const SPEC = {
  ratingScale: { min: 1, max: 5, labels: [] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self'],
      questions: [{ id: 'q1', label: 'Overall', kind: 'rating', required: true, weight: null }],
    },
  ],
  goalsEnabled: false,
};
const version = (versionNo: number, status: 'draft' | 'published') => ({
  id: `00000000-0000-4000-8000-00000000000${versionNo}`,
  templateId: TEMPLATE,
  versionNo,
  spec: SPEC,
  status,
  publishedBy: status === 'published' ? USER : null,
  publishedAt: status === 'published' ? NOW : null,
  createdBy: USER,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
});
const template = {
  id: TEMPLATE,
  name: 'Annual review',
  status: 'active',
  createdBy: USER,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  versions: [version(2, 'draft'), version(1, 'published')],
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  api.listPerformanceTemplates.mockResolvedValue([template]);
});

describe('Settings > People > Performance templates', () => {
  it('PG1 the templates page lists templates and the new-template form', async () => {
    const html = renderToStaticMarkup((await PerformanceTemplatesPage()) as ReactElement);
    const text = visible(html);
    expect(text).toContain('Performance templates');
    expect(text).toContain('New template');
    expect(text).toContain('Go to review cycles');
    expect(html).toContain('href="/performance/cycles"');
    expect(html).toContain(`href="/settings/people/performance-templates/${TEMPLATE}"`);

    const row =
      html
        .split('<tr')
        .find((r) => r.includes('Annual review'))
        ?.split('</tr>')[0] ?? '';
    const cells = row
      .split(/<t[dh]\b/)
      .slice(1)
      .map((cell) => visible(`<x${cell}`).trim());
    expect(cells).toEqual(['Annual review', 'Version 2 Draft', '1']);
    expect(guard.requireSection).toHaveBeenCalledWith('people.performance-templates');
  });
});
