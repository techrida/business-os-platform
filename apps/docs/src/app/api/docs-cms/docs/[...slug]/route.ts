import { NextResponse } from 'next/server';

import { requireCmsApiSession } from '@/lib/cms-auth';
import { DocRecordSchema } from '@/lib/docs-schema';
import { deleteDoc, getDocBySlug, saveDoc } from '@/lib/docs-store';

export const dynamic = 'force-dynamic';

const SLUG_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

interface RouteContext {
  params: Promise<{ slug: string[] }>;
}

function parseSlugSegments(segments: string[] | undefined): string | null {
  if (!segments || segments.length === 0) return null;
  const decoded: string[] = [];
  for (const raw of segments) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (!SLUG_SEGMENT_PATTERN.test(segment)) {
      return null;
    }
    decoded.push(segment);
  }
  return decoded.join('/');
}

export async function GET(_req: Request, context: RouteContext) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  const { slug: rawSegments } = await context.params;
  const slug = parseSlugSegments(rawSegments);
  if (!slug) {
    return NextResponse.json({ error: 'Invalid document slug.' }, { status: 400 });
  }

  try {
    const doc = await getDocBySlug(slug);
    if (!doc) {
      return NextResponse.json({ error: `Document "${slug}" not found.` }, { status: 404 });
    }
    return NextResponse.json({ doc }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[docs-cms] Failed to read doc:', err instanceof Error ? err.name : 'Error');
    return NextResponse.json({ error: 'Failed to load document.' }, { status: 500 });
  }
}

export async function PUT(req: Request, context: RouteContext) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  const { slug: rawSegments } = await context.params;
  const slug = parseSlugSegments(rawSegments);
  if (!slug) {
    return NextResponse.json({ error: 'Invalid document slug.' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = DocRecordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Document validation failed.',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.') || 'root',
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const bodySlug = parsed.data.frontmatter.slug.trim();
  if (bodySlug !== slug) {
    return NextResponse.json(
      {
        error: 'Document validation failed.',
        issues: [
          {
            path: 'frontmatter.slug',
            message: `Slug in body ("${bodySlug}") must match URL slug ("${slug}").`,
          },
        ],
      },
      { status: 400 },
    );
  }

  try {
    const normalized = {
      ...parsed.data,
      frontmatter: {
        ...parsed.data.frontmatter,
        slug,
      },
    };
    const saved = await saveDoc(normalized);
    return NextResponse.json({ doc: saved });
  } catch (err) {
    console.error('[docs-cms] Failed to update doc:', err instanceof Error ? err.name : 'Error');
    return NextResponse.json({ error: 'Failed to save document.' }, { status: 500 });
  }
}

export async function DELETE(_req: Request, context: RouteContext) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  const { slug: rawSegments } = await context.params;
  const slug = parseSlugSegments(rawSegments);
  if (!slug) {
    return NextResponse.json({ error: 'Invalid document slug.' }, { status: 400 });
  }

  try {
    const existing = await getDocBySlug(slug);
    if (!existing) {
      return NextResponse.json({ error: `Document "${slug}" not found.` }, { status: 404 });
    }
    const deleted = await deleteDoc(slug);
    if (!deleted) {
      return NextResponse.json({ error: `Document "${slug}" not found.` }, { status: 404 });
    }
    return NextResponse.json({ deleted: true, slug });
  } catch (err) {
    console.error('[docs-cms] Failed to delete doc:', err instanceof Error ? err.name : 'Error');
    return NextResponse.json({ error: 'Failed to delete document.' }, { status: 500 });
  }
}
