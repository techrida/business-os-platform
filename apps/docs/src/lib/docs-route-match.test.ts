import { describe, expect, it } from 'vitest';
import { matchGuidesForRoute, normalizeAppRoute } from './docs-route-match';
import { DocRecordSchema, type DocRecord } from './docs-schema';

interface DocFixture {
  slug: string;
  title: string;
  type?: 'overview' | 'how-to' | 'quickstart' | 'portal' | 'reference';
  app?: 'workspace' | 'portal-customer' | 'portal-vendor' | 'shared';
  appRoute?: string;
  order?: number;
  status?: 'published' | 'draft';
  demo?: { webmSrc?: string; mp4Src?: string; posterSrc?: string; durationSec: number };
  steps?: Array<{
    id: string;
    title: string;
    summary: string;
    callout?: { tone: 'info' | 'warning' | 'success' | 'error'; title?: string; body: string };
    shot?: {
      id: string;
      src: string;
      alt: string;
      annotations: Array<{
        id: string;
        stepNumber?: number;
        label: string;
        xPct: number;
        yPct: number;
        wPct: number;
        hPct: number;
      }>;
    };
  }>;
  blockedIssues?: Array<{ question: string; answer: string }>;
  related?: Array<{ slug: string; title: string; type: 'how-to' }>;
  bodyMarkdown?: string;
}

function makeDoc(fixture: DocFixture): DocRecord {
  return DocRecordSchema.parse({
    frontmatter: {
      slug: fixture.slug,
      title: fixture.title,
      description: 'A sufficiently long description of the guide.',
      type: fixture.type ?? 'how-to',
      app: fixture.app ?? 'workspace',
      module: 'crm',
      roles: ['sales'],
      lastVerified: '2026-12-22',
      ...(fixture.order !== undefined ? { order: fixture.order } : {}),
      ...(fixture.status !== undefined ? { status: fixture.status } : {}),
      ...(fixture.appRoute !== undefined ? { appRoute: fixture.appRoute } : {}),
    },
    ...(fixture.demo !== undefined
      ? {
          demo: {
            ...fixture.demo,
            chapters: [{ step: 1, label: 'Start', startSec: 0 }],
          },
        }
      : {}),
    ...(fixture.steps !== undefined ? { steps: fixture.steps } : {}),
    ...(fixture.blockedIssues !== undefined ? { blockedIssues: fixture.blockedIssues } : {}),
    ...(fixture.related !== undefined ? { related: fixture.related } : {}),
    ...(fixture.bodyMarkdown !== undefined ? { bodyMarkdown: fixture.bodyMarkdown } : {}),
  });
}

function leadDocs(): DocRecord[] {
  return [
    makeDoc({
      slug: 'workspace/crm/leads/how-to-filter-and-switch-lead-views',
      title: 'How to filter and switch lead views',
      type: 'how-to',
      appRoute: '/leads',
      order: 10,
    }),
    makeDoc({
      slug: 'workspace/crm/leads/overview',
      title: 'Leads overview',
      type: 'overview',
      appRoute: '/leads',
      order: 5,
    }),
    makeDoc({
      slug: 'workspace/crm/leads/create-a-lead',
      title: 'How to create a new lead',
      type: 'how-to',
      appRoute: '/leads/new',
      order: 20,
      demo: {
        webmSrc: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.webm',
        mp4Src: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.mp4',
        posterSrc: '/api/docs-media/workspace/crm/leads/create-a-lead/poster.webp',
        durationSec: 6.5,
      },
      steps: [
        {
          id: 'open-leads',
          title: 'Open Leads and click + Add lead',
          summary: 'Open Leads from the sidebar and click Add lead.',
          callout: { tone: 'info', title: 'Tip', body: 'Search by PAN first.' },
          shot: {
            id: 'open-leads',
            src: '/api/docs-media/workspace/crm/leads/create-a-lead/open-leads.webp',
            alt: 'Leads page with the Add lead button',
            annotations: [
              {
                id: 'btn-add-lead',
                stepNumber: 2,
                label: 'Add lead action',
                xPct: 88.88,
                yPct: 13.62,
                wPct: 8.31,
                hPct: 7.03,
              },
            ],
          },
        },
      ],
      blockedIssues: [{ question: 'Why can I not save?', answer: 'A required field is missing.' }],
      related: [{ slug: 'workspace/crm/leads/overview', title: 'Leads overview', type: 'how-to' }],
      bodyMarkdown: 'BODY-MARKDOWN-SHOULD-NOT-APPEAR',
    }),
    makeDoc({
      slug: 'workspace/crm/leads/how-to-move-a-lead-on-the-board',
      title: 'How to move a lead on the board',
      type: 'how-to',
      appRoute: '/leads?view=board',
      order: 15,
    }),
    makeDoc({
      slug: 'workspace/crm/leads/draft-guide',
      title: 'Draft lead guide',
      type: 'how-to',
      appRoute: '/leads',
      order: 1,
      status: 'draft',
    }),
    makeDoc({
      slug: 'workspace/customers/overview',
      title: 'Customers overview',
      type: 'overview',
      appRoute: '/customers',
      order: 1,
    }),
  ];
}

describe('normalizeAppRoute', () => {
  it('strips query strings and hashes, ensures a leading slash and trims trailing slashes', () => {
    expect(normalizeAppRoute('/leads/')).toBe('/leads');
    expect(normalizeAppRoute('/leads?view=board#top')).toBe('/leads');
    expect(normalizeAppRoute('leads')).toBe('/leads');
    expect(normalizeAppRoute('/')).toBe('/');
    expect(normalizeAppRoute('/leads/new/')).toBe('/leads/new');
  });

  it('normalizes UUID and purely numeric path segments to [id]', () => {
    expect(normalizeAppRoute('/leads/42')).toBe('/leads/[id]');
    expect(normalizeAppRoute('/leads/42/tasks/7')).toBe('/leads/[id]/tasks/[id]');
    expect(normalizeAppRoute('/customers/123E4567-E89B-12D3-A456-426614174000/edit')).toBe(
      '/customers/[id]/edit',
    );
    expect(normalizeAppRoute('/leads/[id]')).toBe('/leads/[id]');
  });
});

describe('matchGuidesForRoute (workspace)', () => {
  it('matches exact routes and sibling /new flows, ordered by priority', () => {
    const guides = matchGuidesForRoute(leadDocs(), { app: 'workspace', route: '/leads' });
    expect(guides.map((guide) => guide.slug)).toEqual([
      'workspace/crm/leads/create-a-lead',
      'workspace/crm/leads/how-to-filter-and-switch-lead-views',
      'workspace/crm/leads/how-to-move-a-lead-on-the-board',
      'workspace/crm/leads/overview',
    ]);
  });

  it('boosts the guide whose appRoute view matches ?view=', () => {
    const guides = matchGuidesForRoute(leadDocs(), {
      app: 'workspace',
      route: '/leads',
      view: 'board',
    });
    expect(guides.map((guide) => guide.slug)).toEqual([
      'workspace/crm/leads/how-to-move-a-lead-on-the-board',
      'workspace/crm/leads/create-a-lead',
      'workspace/crm/leads/how-to-filter-and-switch-lead-views',
      'workspace/crm/leads/overview',
    ]);
  });

  it('matches only the exact creation route on /leads/new', () => {
    const guides = matchGuidesForRoute(leadDocs(), { app: 'workspace', route: '/leads/new' });
    expect(guides.map((guide) => guide.slug)).toEqual(['workspace/crm/leads/create-a-lead']);
  });

  it('matches dynamic [id] routes after normalizing UUID and numeric segments', () => {
    const docs = [
      ...leadDocs(),
      makeDoc({
        slug: 'workspace/crm/leads/how-to-qualify-a-lead',
        title: 'How to qualify a lead',
        type: 'how-to',
        appRoute: '/leads/[id]',
        order: 12,
      }),
    ];
    const guides = matchGuidesForRoute(docs, {
      app: 'workspace',
      route: '/leads/123e4567-e89b-12d3-a456-426614174000',
    });
    expect(guides.map((guide) => guide.slug)).toEqual([
      'workspace/crm/leads/how-to-qualify-a-lead',
    ]);
  });

  it('excludes drafts, unrelated routes and non-matching apps', () => {
    const docs = [
      ...leadDocs(),
      makeDoc({
        slug: 'shared/lead-notes',
        title: 'Shared lead notes',
        type: 'how-to',
        app: 'shared',
        appRoute: '/leads',
        order: 2,
      }),
      makeDoc({
        slug: 'portal/customer/quotations',
        title: 'Your Quotations',
        type: 'portal',
        app: 'portal-customer',
        appRoute: '/leads',
        order: 1,
      }),
    ];
    const guides = matchGuidesForRoute(docs, { app: 'workspace', route: '/leads' });
    expect(guides.map((guide) => guide.slug)).not.toContain('workspace/crm/leads/draft-guide');
    expect(guides.map((guide) => guide.slug)).not.toContain('portal/customer/quotations');
    expect(guides.map((guide) => guide.slug)).toContain('shared/lead-notes');
    expect(matchGuidesForRoute(docs, { app: 'workspace', route: '/unknown' })).toEqual([]);
  });

  it('returns a clean payload: blockedIssues kept, related/bodyMarkdown and other fields omitted', () => {
    const guides = matchGuidesForRoute(leadDocs(), { app: 'workspace', route: '/leads' });
    const created = guides.find((guide) => guide.slug === 'workspace/crm/leads/create-a-lead');
    expect(created).toBeDefined();
    if (!created) return;

    expect(created.docsUrl).toBe('/docs/workspace/crm/leads/create-a-lead');
    expect(created.roles).toEqual(['sales']);
    expect(created.permissions).toEqual([]);
    expect(created.blockedIssues).toEqual([
      { question: 'Why can I not save?', answer: 'A required field is missing.' },
    ]);
    expect(created.demo?.webmSrc).toBe(
      '/api/docs-media/workspace/crm/leads/create-a-lead/demo.webm',
    );
    expect(created.steps[0]?.callout?.body).toBe('Search by PAN first.');
    expect(created.steps[0]?.shot?.annotations[0]).toMatchObject({
      id: 'btn-add-lead',
      stepNumber: 2,
      xPct: 88.88,
      yPct: 13.62,
      wPct: 8.31,
      hPct: 7.03,
    });

    const keys = Object.keys(created);
    for (const omitted of [
      'related',
      'bodyMarkdown',
      'HelpFooter',
      'atAGlance',
      'stateFlow',
      'roleMatrix',
      'checklist',
      'handoffs',
    ]) {
      expect(keys).not.toContain(omitted);
    }
    expect(JSON.stringify(created)).not.toContain('BODY-MARKDOWN-SHOULD-NOT-APPEAR');
  });
});

describe('matchGuidesForRoute (portal)', () => {
  const docs = [
    makeDoc({
      slug: 'portal/customer/quotations',
      title: 'Your Quotations',
      type: 'portal',
      app: 'portal-customer',
      appRoute: '/quotations',
      order: 30,
    }),
    makeDoc({
      slug: 'portal/customer/accept-a-quotation',
      title: 'Accept a quotation',
      type: 'how-to',
      app: 'portal-customer',
      appRoute: '/quotations',
      order: 5,
    }),
    makeDoc({
      slug: 'portal/vendor/rfq-and-bids',
      title: 'RFQs and bids',
      type: 'portal',
      app: 'portal-vendor',
      appRoute: '/vendor/rfqs',
      order: 10,
    }),
    makeDoc({
      slug: 'portal/customer/wrong-vendor-route',
      title: 'Wrong vendor route',
      type: 'portal',
      app: 'portal-customer',
      appRoute: '/vendor/rfqs',
      order: 1,
    }),
    makeDoc({
      slug: 'portal/vendor/wrong-customer-route',
      title: 'Wrong customer route',
      type: 'portal',
      app: 'portal-vendor',
      appRoute: '/quotations',
      order: 1,
    }),
  ];

  it('narrows customer routes to portal-customer and groups portal/how-to first', () => {
    const guides = matchGuidesForRoute(docs, { app: 'portal', route: '/quotations' });
    expect(guides.map((guide) => guide.slug)).toEqual([
      'portal/customer/accept-a-quotation',
      'portal/customer/quotations',
    ]);
  });

  it('narrows /vendor routes to portal-vendor', () => {
    const guides = matchGuidesForRoute(docs, { app: 'portal', route: '/vendor/rfqs' });
    expect(guides.map((guide) => guide.slug)).toEqual(['portal/vendor/rfq-and-bids']);
  });

  it('matches the updated vendor detail route after id normalization', () => {
    const vendorDocs = [
      makeDoc({
        slug: 'portal/vendor/rfq-and-bids',
        title: 'RFQs and bids',
        type: 'portal',
        app: 'portal-vendor',
        appRoute: '/vendor/rfqs/[id]',
        order: 10,
      }),
    ];
    const guides = matchGuidesForRoute(vendorDocs, {
      app: 'portal',
      route: '/vendor/rfqs/123',
    });
    expect(guides.map((guide) => guide.slug)).toEqual(['portal/vendor/rfq-and-bids']);
  });
});
