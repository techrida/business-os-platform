import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DocsShell } from '@/components/shell';
import {
  HowToTemplate,
  OverviewTemplate,
  PortalTemplate,
  QuickstartTemplate,
} from '@/components/templates';
import { buildSidebarNav, extractTocHeadings, getDocBySlug, listDocs } from '@/lib/docs-store';

interface DocPageProps {
  params: Promise<{ slug: string[] }>;
}

export async function generateMetadata({ params }: DocPageProps): Promise<Metadata> {
  const { slug } = await params;
  const doc = await getDocBySlug(slug.join('/'));
  if (!doc) {
    return { title: 'Guide not found — Business OS Docs' };
  }
  return {
    title: `${doc.frontmatter.title} — Business OS Docs`,
    description: doc.frontmatter.description,
  };
}

export default async function DocDetailPage({ params }: DocPageProps) {
  const { slug } = await params;
  const fullSlug = slug.join('/');

  const [doc, allDocs] = await Promise.all([getDocBySlug(fullSlug), listDocs()]);
  if (!doc) {
    notFound();
  }

  const nav = buildSidebarNav(allDocs);
  const toc = extractTocHeadings(doc);

  let content;
  switch (doc.frontmatter.type) {
    case 'how-to':
      content = <HowToTemplate doc={doc} />;
      break;
    case 'quickstart':
      content = <QuickstartTemplate doc={doc} />;
      break;
    case 'portal':
      content = <PortalTemplate doc={doc} />;
      break;
    case 'overview':
    case 'reference':
    default:
      content = <OverviewTemplate doc={doc} />;
      break;
  }

  return (
    <DocsShell
      nav={nav}
      toc={toc}
      activeSlug={doc.frontmatter.slug}
      activeApp={doc.frontmatter.app}
      appRoute={doc.frontmatter.appRoute}
    >
      {content}
    </DocsShell>
  );
}
