import type { PerformanceTemplateDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS } from '@/components/people/labels/performance';
import { NewTemplateForm } from '@/components/people/performance/template-editor';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listPerformanceTemplates } from '@/lib/api-performance';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';

// Settings > People > Performance templates (P7 unit H24): the template list and the new-template form.

export const metadata: Metadata = { title: 'Performance templates · Business OS' };

const PATH = '/settings/people/performance-templates';

function TemplateTable({ templates }: { templates: readonly PerformanceTemplateDto[] }) {
  return (
    <Table caption="Templates">
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Latest version</Th>
          <Th align="end">Published versions</Th>
        </tr>
      </thead>
      <tbody>
        {templates.map((t) => {
          const latest = t.versions.reduce<PerformanceTemplateDto['versions'][number] | null>(
            (top, v) => (top === null || v.versionNo > top.versionNo ? v : top),
            null,
          );
          return (
            <tr key={t.id}>
              <Td>
                <Link href={`${PATH}/${t.id}`}>{t.name}</Link>
              </Td>
              <Td>
                {latest ? (
                  <>
                    {`Version ${latest.versionNo}`}{' '}
                    <Badge tone={latest.status === 'published' ? 'success' : 'pending'}>
                      {PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS[latest.status]}
                    </Badge>
                  </>
                ) : null}
              </Td>
              <Td align="end">{t.versions.filter((v) => v.status === 'published').length}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export default async function PerformanceTemplatesPage(): Promise<React.JSX.Element> {
  const session = await requireSection('people.performance-templates');
  const templates = await section('view templates', () => listPerformanceTemplates(session));
  return (
    <Page>
      <BackToSettings />
      <PageHeader
        title="Performance templates"
        description="The questions of a review."
        actions={
          <LinkButton href="/performance/cycles" variant="secondary">
            Go to review cycles
          </LinkButton>
        }
      />
      <div className={styles.column}>
        <Panel title="New template">
          <NewTemplateForm />
        </Panel>
        <Panel title="Templates">
          {!templates.ok ? (
            <SectionError message={templates.message} />
          ) : templates.data.length === 0 ? (
            <EmptyState title="No templates yet" headingLevel={3}>
              Write the questions of a review, then publish them.
            </EmptyState>
          ) : (
            <TemplateTable templates={templates.data} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
