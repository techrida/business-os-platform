import type { Metadata } from 'next';

import { LinkButton } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';
import { listDocumentTemplates } from '@/lib/api-templates';

import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { TemplateList } from './_components/template-list';

export const metadata: Metadata = { title: 'Templates · Business OS' };

export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ documentType?: string | string[] }>;
}) {
  const session = await requireSection('commercial.templates');
  const raw = (await searchParams).documentType;
  const documentType = raw === 'contract' ? 'contract' : 'quotation';
  const loaded = await section('view the templates', () =>
    listDocumentTemplates(session, { documentType }),
  );

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Templates"
        actions={
          <LinkButton href={`/settings/documents/templates/new?documentType=${documentType}`}>
            New template
          </LinkButton>
        }
      />
      {loaded.ok ? (
        <TemplateList templates={loaded.data} documentType={documentType} />
      ) : (
        <SectionError message={loaded.message} />
      )}
    </Page>
  );
}
