import { NextResponse } from 'next/server';

import { requireCmsApiSession } from '@/lib/cms-auth';
import { DocRecordSchema } from '@/lib/docs-schema';
import { getDocBySlug, listDocs, saveDoc } from '@/lib/docs-store';

export const dynamic = 'force-dynamic';

const SLUG_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

function isSafeSlug(slug: string): boolean {
  if (!slug || slug.includes('\\') || slug.startsWith('/') || slug.endsWith('/')) {
    return false;
  }
  const segments = slug.split('/');
  return segments.every((segment) => SLUG_SEGMENT_PATTERN.test(segment));
}

export async function GET() {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  try {
    const docs = await listDocs();
    return NextResponse.json({ docs }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[docs-cms] Failed to list docs:', err instanceof Error ? err.name : 'Error');
    return NextResponse.json({ error: 'Failed to load documentation records.' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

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

  const slug = parsed.data.frontmatter.slug.trim();
  if (!isSafeSlug(slug)) {
    return NextResponse.json(
      {
        error: 'Document validation failed.',
        issues: [
          {
            path: 'frontmatter.slug',
            message:
              'Slug must use lowercase letters, numbers, hyphens, underscores, and single forward slashes.',
          },
        ],
      },
      { status: 400 },
    );
  }

  const url = new URL(req.url);
  const overwrite = url.searchParams.get('overwrite') === 'true';

  try {
    if (!overwrite) {
      const existing = await getDocBySlug(slug);
      if (existing) {
        return NextResponse.json(
          { error: `A document with slug "${slug}" already exists.` },
          { status: 409 },
        );
      }
    }

    const normalized = {
      ...parsed.data,
      frontmatter: {
        ...parsed.data.frontmatter,
        slug,
      },
    };
    const saved = await saveDoc(normalized);
    return NextResponse.json({ doc: saved }, { status: 201 });
  } catch (err) {
    console.error('[docs-cms] Failed to create doc:', err instanceof Error ? err.name : 'Error');
    return NextResponse.json({ error: 'Failed to save document.' }, { status: 500 });
  }
}
