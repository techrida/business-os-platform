import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DocRecordSchema } from '@/lib/docs-schema';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ listDocs: vi.fn() }));

vi.mock('@/lib/docs-store', () => ({ listDocs: mocks.listDocs }));

const leadDoc = DocRecordSchema.parse({
  frontmatter: {
    slug: 'workspace/crm/leads/create-a-lead',
    title: 'How to create a new lead',
    description: 'Capture a new customer inquiry with NPR estimate and BS follow-up date.',
    type: 'how-to',
    app: 'workspace',
    module: 'crm',
    roles: ['sales'],
    appRoute: '/leads/new',
    lastVerified: '2026-12-22',
    order: 10,
  },
  steps: [{ id: 'open', title: 'Open Leads', summary: 'Open Leads and click Add lead.' }],
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.listDocs.mockResolvedValue([leadDoc]);
});

describe('GET /api/docs-guide', () => {
  it('returns matched guides as JSON with no-store', async () => {
    const response = await GET(
      new Request('http://docs.local/api/docs-guide?app=workspace&route=/leads&view=board'),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as {
      app: string;
      route: string;
      guides: Array<{ slug: string; docsUrl: string }>;
    };
    expect(body.app).toBe('workspace');
    expect(body.route).toBe('/leads');
    expect(body.guides).toHaveLength(1);
    expect(body.guides[0]).toMatchObject({
      slug: 'workspace/crm/leads/create-a-lead',
      docsUrl: '/docs/workspace/crm/leads/create-a-lead',
    });
    expect(mocks.listDocs).toHaveBeenCalledWith({ includeDrafts: false });
  });

  it('accepts the portal app and passes the route to the matcher', async () => {
    mocks.listDocs.mockResolvedValue([]);
    const response = await GET(
      new Request('http://docs.local/api/docs-guide?app=portal&route=/vendor/rfqs'),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      app: 'portal',
      route: '/vendor/rfqs',
      guides: [],
    });
  });

  it.each([
    'http://docs.local/api/docs-guide?route=/leads',
    'http://docs.local/api/docs-guide?app=portal-customer&route=/leads',
  ])('rejects an invalid app with 400: %s', async (url) => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(400);
    expect(mocks.listDocs).not.toHaveBeenCalled();
  });

  it.each([
    'http://docs.local/api/docs-guide?app=workspace',
    'http://docs.local/api/docs-guide?app=workspace&route=',
    'http://docs.local/api/docs-guide?app=workspace&route=leads',
  ])('rejects a missing or non-root route with 400: %s', async (url) => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(400);
    expect(mocks.listDocs).not.toHaveBeenCalled();
  });
});
