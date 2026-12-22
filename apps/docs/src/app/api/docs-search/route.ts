import { NextResponse } from 'next/server';
import { buildSearchIndex, listDocs } from '@/lib/docs-store';

export const runtime = 'nodejs';

export async function GET() {
  const docs = await listDocs({ includeDrafts: false });
  const index = buildSearchIndex(docs);
  return NextResponse.json(
    { entries: index },
    {
      headers: {
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
      },
    },
  );
}
