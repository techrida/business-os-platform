import { DocsShell } from '@/components/shell';
import { DocsHubTemplate, type HubDocSummary } from '@/components/templates';
import { buildSidebarNav, listDocs } from '@/lib/docs-store';

export const metadata = {
  title: 'Business OS Documentation',
  description:
    'Step-by-step guides, workflow overviews, role quickstarts, and customer/vendor portal help for Business OS.',
};

export default async function DocsHubPage() {
  const docs = await listDocs({ includeDrafts: false });
  const nav = buildSidebarNav(docs);
  const summaries: HubDocSummary[] = docs.map((d) => ({
    slug: d.frontmatter.slug,
    title: d.frontmatter.title,
    shortTitle: d.frontmatter.shortTitle,
    description: d.frontmatter.description,
    type: d.frontmatter.type,
    app: d.frontmatter.app,
    module: d.frontmatter.module,
  }));

  return (
    <DocsShell nav={nav} toc={[]} activeApp="workspace" wideContent={true}>
      <DocsHubTemplate docs={summaries} />
    </DocsShell>
  );
}
