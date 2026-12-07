import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import type { WorkflowVersion } from '@/lib/api-admin';

import { VersionHistory } from './version-history';

vi.mock('./actions', () => ({ publishVersionAction: vi.fn(), restoreVersionAction: vi.fn() }));

const VERSIONS: WorkflowVersion[] = [
  { id: 'v1', version: 1, status: 'retired', spec: {}, publishedAt: '2026-11-01T00:00:00.000Z' },
  { id: 'v2', version: 2, status: 'published', spec: {}, publishedAt: '2026-11-02T00:00:00.000Z' },
  {
    id: 'v3',
    version: 3,
    status: 'draft',
    spec: {},
    publishedAt: null,
    createdBy: 'u1',
    savedByCaller: true,
  },
];

const render = (canRestore: boolean) =>
  renderToStaticMarkup(
    <VersionHistory
      workflowKey="memo_review"
      workflowName="Memo review"
      versions={VERSIONS}
      canRestore={canRestore}
      canPublish
      people={{ u1: 'Mina' }}
      groups={{}}
    />,
  );

const count = (html: string, needle: string) => html.split(needle).length - 1;

it('offers Restore on retired versions only, to an editor', () => {
  const html = render(true);
  expect(count(html, 'Restore<span class="sr-only"> version 1 of Memo review</span>')).toBe(1);
  expect(count(html, 'Restore<span')).toBe(1);
  expect(html).toContain('Saved by Mina');
  expect(html).toContain('You saved this draft, so another Management member publishes it.');
});

it('offers no Restore without the edit permission', () => {
  expect(render(false)).not.toContain('Restore<span');
});
